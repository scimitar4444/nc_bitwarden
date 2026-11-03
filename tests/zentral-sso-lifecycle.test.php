<?php

declare(strict_types=1);

namespace OCP\Http\Client { interface IClientService {
} }

namespace OCP { interface ISession {
} }

namespace OCA\NcBitwarden\Service {
	final class UserSettingsService {
		public function getSettings(string $id): array {
			return ['sso_enabled' => true,'server_type' => 'selfhosted','custom_url' => 'https://vault.example.test','classic_login_allowed' => false];
		}
		public function getApiUrls(string $id): array {
			return ['identity' => 'https://vault.example.test/identity','api' => 'https://vault.example.test/api'];
		}
		public function assertProviderAccessAllowed(string $id): void {
		}
	}
}

namespace {
	require __DIR__ . '/../lib/Service/SsoAccountStateDetector.php';
	require __DIR__ . '/../lib/Service/SsoService.php';
	require __DIR__ . '/../lib/Service/VaultwardenProxyService.php';
	final class LifecycleSession implements \OCP\ISession {
		public array $values = [];
		public function get(string $key): mixed {
			return $this->values[$key] ?? null;
		}
		public function set(string $key, mixed $value): void {
			$this->values[$key] = $value;
		}
		public function remove(string $key): void {
			unset($this->values[$key]);
		}
	}
	final class LifecycleResponse {
		public function __construct(
			private array $data,
		) {
		}
		public function getBody(): string {
			return json_encode($this->data, JSON_THROW_ON_ERROR);
		}
	}
	final class LifecycleHttp implements \OCP\Http\Client\IClientService {
		public bool $fail = false;
		public function newClient(): self {
			return $this;
		}
		public function get(string $url, array $options): LifecycleResponse {
			if ($this->fail) {
				throw new \RuntimeException('synthetic-private-error');
			}
			return new LifecycleResponse(['_status' => 0,'key' => '2.synthetic-key','privateKey' => '2.synthetic-private','accountKeys' => ['publicKeyEncryptionKeyPair' => ['publicKey' => 'synthetic-public']]]);
		}
		public function post(string $url, array $options): LifecycleResponse {
			return new LifecycleResponse(['access_token' => 'synthetic-refreshed-token','expires_in' => 3600]);
		}
	}
	function expect(bool $condition): void {
		if (!$condition) {
			throw new \RuntimeException('SSO lifecycle assertion failed');
		}
	}
	function setupLifecycle(): array {
		$session = new LifecycleSession();
		$http = new LifecycleHttp();
		$settings = new \OCA\NcBitwarden\Service\UserSettingsService();
		return [$session,$http,new \OCA\NcBitwarden\Service\SsoService($http, $session, $settings),new \OCA\NcBitwarden\Service\VaultwardenProxyService($http, $session, $settings)];
	}
	function finish($sso): void {
		$method = new \ReflectionMethod($sso, 'finishSuccessfulLogin');
		$method->setAccessible(true);
		$method->invoke($sso, 'nc-staff', ['access_token' => 'synthetic-token','refresh_token' => 'synthetic-refresh','Key' => '2.synthetic-key','PrivateKey' => '2.synthetic-private','UserDecryptionOptions' => ['HasMasterPassword' => true,'MasterPasswordUnlock' => ['Salt' => 'staff@example.test']]]);
	}
	[$session,$http,$sso,$proxy] = setupLifecycle();
	finish($sso);
	expect(strlen($session->get('bw_sso_login_id')) === 64);
	expect($session->get('bw_sso_nextcloud_user_id') === 'nc-staff');
	expect($session->get('bw_sso_provider_fingerprint') === $session->get('bw_provider_fingerprint'));
	$id = $session->get('bw_sso_login_id');
	$proxy->refreshToken('nc-staff');
	expect($session->get('bw_sso_login_id') === $id && $session->get('bw_access_token') === 'synthetic-refreshed-token');
	$sso->logout();
	expect($session->get('bw_sso_login_id') === null && $session->get('bw_sso_provider_fingerprint') === null);
	finish($sso);
	$proxy->logout();
	expect($session->get('bw_sso_login_id') === null);
	finish($sso);
	$sso->createAuthorizationUrl('nc-staff');
	expect($session->get('bw_sso_login_id') === null);
	finish($sso);
	try {
		$proxy->login('nc-staff', []);
	} catch (\RuntimeException $error) {
	}
	expect($session->get('bw_sso_login_id') === null);
	[$session,$http,$sso] = setupLifecycle();
	$http->fail = true;
	try {
		finish($sso);
	} catch (\RuntimeException $error) {
	}
	expect($session->get('bw_sso_login_id') === null && $session->get('bw_access_token') === null);
	echo "Zentral SSO lifecycle: 7 cases passed.\n";
}
