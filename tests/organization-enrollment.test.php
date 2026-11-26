<?php

declare(strict_types=1);

namespace OCP {
	interface IRequest {
	}
	interface IConfig {
	}
	interface ISession {
	}
}

namespace OCP\Http\Client {
	interface IClientService {
	}
}

namespace OCP\AppFramework {
	class Controller {
		public function __construct(
			string $appName,
			protected \OCP\IRequest $request,
		) {
		}
	}
}

namespace OCP\AppFramework\Http {
	class JSONResponse {
		public array $headers = [];
		public function __construct(
			public array $data = [],
			public int $status = 200,
		) {
		}
		public function addHeader(string $name, string $value): void {
			$this->headers[$name] = $value;
		}
	}
}

namespace Symfony\Component\Process {
	class Process {
		public static array $calls = [];
		public static string $output = '{"state":"pending_confirmation"}';
		public static string $stderr = '';
		public function __construct(array $command, $cwd, $env, string $input, $timeout) {
			self::$calls[] = ['command' => $command, 'input' => $input];
		}
		public function run(): void {
		}
		public function isSuccessful(): bool {
			return true;
		}
		public function getOutput(): string {
			return self::$output;
		}
		public function getErrorOutput(): string {
			return self::$stderr;
		}
	}
}

namespace OCA\NcBitwarden\Service {
	class UserSettingsService {
		public function getApiUrls(string $uid): array {
			return ['api' => 'https://vault.example.invalid/api', 'identity' => 'https://vault.example.invalid/identity'];
		}
	}
}

namespace {
	use OCA\NcBitwarden\Controller\OrganizationEnrollmentController;
	use OCA\NcBitwarden\Service\OrganizationEnrollmentClient;
	use OCA\NcBitwarden\Service\VaultwardenProxyService;
	use Symfony\Component\Process\Process;

	require __DIR__ . '/../lib/Service/OrganizationEnrollmentClient.php';
	require __DIR__ . '/../lib/Service/VaultwardenProxyService.php';
	require __DIR__ . '/../lib/Controller/OrganizationEnrollmentController.php';

	function fixture(array $body = []): array {
		$config = new class implements \OCP\IConfig {
			public array $values = ['organization_enrollment_enabled' => 'yes', 'organization_enrollment_api_url' => 'https://vault.example.invalid/api', 'warden_enrollment_ssh_host' => 'broker.example.invalid'];
			public function getSystemValueString(string $key, string $default): string {
				return $this->values[$key] ?? $default;
			}
			public function getAppValue(string $app, string $key, string $default): string {
				return $this->values[$key] ?? $default;
			}
		};
		$session = new class implements \OCP\ISession {
			public array $values;
			public function __construct() {
				$this->values = ['bw_access_token' => 'synthetic-secret-session', 'bw_token_expiry' => time() + 3600,
					'bw_provider_fingerprint' => hash('sha256', "https://vault.example.invalid/identity\nhttps://vault.example.invalid/api")];
			}
			public function get(string $key): mixed {
				return $this->values[$key] ?? null;
			}
			public function remove(string $key): void {
				unset($this->values[$key]);
			}
		};
		$request = new class($body) implements \OCP\IRequest {
			public function __construct(
				private array $body,
			) {
			}
			public function getParam(string $key, mixed $default): mixed {
				return $this->body[$key] ?? $default;
			}
			public function throwDecodingExceptionIfAny(): void {
			}
		};
		$proxy = new VaultwardenProxyService(new class implements \OCP\Http\Client\IClientService {},
			$session, new \OCA\NcBitwarden\Service\UserSettingsService());
		$client = new OrganizationEnrollmentClient($config);
		$controller = new OrganizationEnrollmentController('nc_bitwarden', $request, $proxy, $client, 'synthetic-nextcloud-user');
		Process::$calls = [];
		Process::$stderr = '';
		Process::$output = '{"state":"pending_confirmation"}';
		return [$controller, $session, $client, $config];
	}
	$passed = 0;
	function check(bool $value, string $label): void {
		global $passed;
		if (!$value) {
			throw new RuntimeException($label);
		}
		$passed++;
	}
	[$controller] = fixture(['accessToken' => 'forged', 'userId' => 'other-user']);
	$response = $controller->ensure();
	$call = Process::$calls[0];
	$data = json_decode($call['input'], true);
	check($data['accessToken'] === 'synthetic-secret-session' && !isset($data['userId']), 'Only the existing session authenticates the broker caller');
	check(!str_contains(implode(' ', $call['command']), $data['accessToken']), 'Bearer never appears in SSH process arguments');
	check($response->data === ['state' => 'pending_confirmation'] && $response->headers['Cache-Control'] === 'no-store', 'Enrollment response contains no credential and cannot be cached');
	check(in_array('StrictHostKeyChecking=yes', $call['command'], true) && end($call['command']) === 'warden-enrollment-v1', 'Pinned forced-command transport is used');
	[$controller, $session] = fixture();
	unset($session->values['bw_access_token']);
	check($controller->ensure()->status === 401 && Process::$calls === [], 'Missing session cannot contact broker');
	[$controller, $session] = fixture();
	$session->values['bw_provider_fingerprint'] = 'other-provider';
	check($controller->ensure()->status === 401 && Process::$calls === [], 'Provider revision change invalidates enrollment access');
	[$controller, $session, $client] = fixture();
	try {
		$client->execute('ensure', 'secret', 'https://wrong.invalid/api');
		check(false, 'Wrong provider accepted');
	} catch (RuntimeException $e) {
		check($e->getCode() === 403 && Process::$calls === [], 'Wrong provider fails before credential transmission');
	}
	[$controller, $session, $client, $config] = fixture();
	$config->values['organization_enrollment_enabled'] = 'no';
	check($controller->ensure()->data['state'] === 'disabled' && Process::$calls === [], 'Disabled feature does not start SSH');
	[$controller] = fixture();
	Process::$stderr = 'synthetic-secret-session must not be reflected';
	$response = $controller->ensure();
	check($response->status === 503 && $response->data['error'] === 'ENROLLMENT_UNAVAILABLE', 'Transport errors never expose process output or credentials');
	[$controller] = fixture();
	Process::$output = '{"error":"ORGANIZATION_ADMIN_REQUIRED","status":403}';
	check($controller->queue()->status === 403, 'Native organization-owner restriction remains a denial');
	[$controller] = fixture(['confirmations' => array_fill(0, 11, [])]);
	check($controller->confirm()->status === 400 && Process::$calls === [], 'Oversized confirmation batch fails before transport');
	[$controller] = fixture(['confirmations' => [['membershipId' => 'synthetic-member', 'key' => '4.synthetic-wrapped-key']]]);
	$controller->confirm();
	$data = json_decode(Process::$calls[0]['input'], true);
	check($data['operation'] === 'confirm' && $data['confirmations'][0]['key'] === '4.synthetic-wrapped-key', 'Only the encrypted per-user key is carried to the broker');
	echo "Organization enrollment: $passed checks passed.\n";
}
