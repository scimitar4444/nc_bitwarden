<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\Service;

use OCP\IConfig;
use Symfony\Component\Process\Process;

final class OrganizationEnrollmentClient {

	public function __construct(
		private IConfig $config,
	) {
	}

	public function execute(string $operation, string $token, string $providerApiUrl, array $confirmations = []): array {
		if ($this->config->getAppValue('nc_bitwarden', 'organization_enrollment_enabled', 'no') !== 'yes') {
			return ['enabled' => false, 'state' => 'disabled'];
		}

		if (!in_array($operation, ['ensure', 'queue', 'confirm'], true)
			|| $providerApiUrl !== $this->config->getAppValue('nc_bitwarden', 'organization_enrollment_api_url', '')) {
			throw new \RuntimeException('PROVIDER_OR_OPERATION_MISMATCH', 403);
		}

		$request = ['operation' => $operation, 'accessToken' => $token, 'providerApiUrl' => $providerApiUrl];
		if ($operation === 'confirm') {
			$request['confirmations'] = $confirmations;
		}
		$input = json_encode($request, JSON_THROW_ON_ERROR);
		if (strlen($input) > 32768) {
			throw new \RuntimeException('INVALID_CONFIRMATION_BATCH', 400);
		}
		$host = $this->config->getSystemValueString('warden_enrollment_ssh_host', '');
		if ($host === '' || !preg_match('/^[a-z0-9.-]+$/iD', $host)) {
			throw new \RuntimeException('ENROLLMENT_UNAVAILABLE', 503);
		}

		// Fixed, forced-command SSH transport. Credentials go only through stdin;
		// neither tokens nor key envelopes appear in process arguments or logs.
		$process = new Process([
			'/usr/bin/ssh', '-T', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
			'-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8',
			'-o', 'UserKnownHostsFile=/var/lib/nextcloud/warden-enrollment/known_hosts',
			'-i', '/var/lib/nextcloud/warden-enrollment/id_ed25519',
			'root@' . $host, 'warden-enrollment-v1',
		], null, null, $input, 90);
		try {
			$process->run();
			if (!$process->isSuccessful() || trim($process->getErrorOutput()) !== '') {
				throw new \RuntimeException('ENROLLMENT_UNAVAILABLE', 503);
			}
			$output = $process->getOutput();
			if (strlen($output) > 131072) {
				throw new \RuntimeException('ENROLLMENT_UNAVAILABLE', 503);
			}
			$result = json_decode($output, true, 32, JSON_THROW_ON_ERROR);
		} catch (\Throwable) {
			throw new \RuntimeException('ENROLLMENT_UNAVAILABLE', 503);
		}

		if (!is_array($result)) {
			throw new \RuntimeException('ENROLLMENT_UNAVAILABLE', 503);
		}
		if (isset($result['error'])) {
			$error = is_string($result['error']) && preg_match('/^[A-Z_]{1,80}$/D', $result['error'])
				? $result['error'] : 'ENROLLMENT_UNAVAILABLE';
			$status = (int)($result['status'] ?? 503);
			throw new \RuntimeException($error, $status >= 400 && $status <= 599 ? $status : 503);
		}
		return $result;
	}
}
