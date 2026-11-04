<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\Service;

use OCP\IConfig;
use OCP\ISession;

/** A read-only, authenticated context; never accepts a client account claim. */
final class ZentralUnlockContextService {
	public function __construct(
		private IConfig $config,
		private ISession $session,
		private UserSettingsService $settings,
		private VaultwardenProxyService $proxy,
	) {
	}

	public function getContext(string $userId, mixed $challenge): array {
		if (!self::isReleaseEnabled($this->config) && $this->config->getAppValue(
			'nc_bitwarden', 'zentral_unlock_prototype_enabled', 'no',
		) !== 'yes') {
			throw new \RuntimeException('FEATURE_DISABLED', 403);
		}
		if ($userId === '') {
			throw new \RuntimeException('SESSION_LOCKED', 401);
		}
		if (!self::isUserEnabled($this->config, $userId)) {
			throw new \RuntimeException('FEATURE_DISABLED', 403);
		}
		if (!is_string($challenge)
			|| !preg_match('/^[A-Za-z0-9_-]{43}$/D', $challenge)
			|| rtrim(strtr(base64_encode((string)base64_decode(
				strtr($challenge, '-_', '+/') . '=', true,
			)), '+/', '-_'), '=') !== $challenge) {
			throw new \RuntimeException('INVALID_REQUEST', 400);
		}
		// Reject an absent/foreign SSO owner before settings can lazily create a
		// device identifier. The resolved provider is independently checked below.
		$currentProvider = $this->session->get('bw_provider_fingerprint');
		if (!is_string($currentProvider) || preg_match('/^[a-f0-9]{64}$/D', $currentProvider) !== 1) {
			throw new \RuntimeException('SESSION_LOCKED', 401);
		}
		$this->assertSsoSession($currentProvider, $userId);
		$this->settings->assertProviderAccessAllowed($userId);
		$settings = $this->settings->getSettings($userId);
		if (($settings['sso_enabled'] ?? false) !== true
			|| ($settings['server_type'] ?? '') !== 'selfhosted') {
			throw new \RuntimeException('ACCOUNT_MISMATCH', 403);
		}
		$provider = self::canonicalProvider($settings['custom_url'] ?? '');
		$urls = $this->settings->getApiUrls($userId);
		if (($urls['identity'] ?? '') !== $provider . '/identity'
			|| ($urls['api'] ?? '') !== $provider . '/api') {
			throw new \RuntimeException('ACCOUNT_MISMATCH', 403);
		}
		$fingerprint = hash('sha256', $urls['identity'] . "\n" . $urls['api']);
		$loginId = $this->assertSsoSession($fingerprint, $userId);
		try {
			$profile = $this->proxy->apiRequest($userId, 'GET', '/accounts/profile');
		} catch (\Throwable $error) {
			throw new \RuntimeException(
				$error->getCode() === 401 ? 'SESSION_LOCKED' : 'CONTEXT_UNAVAILABLE',
				$error->getCode() === 401 ? 401 : 503,
			);
		}
		if (!hash_equals($loginId, $this->assertSsoSession($fingerprint, $userId))) {
			throw new \RuntimeException('ACCOUNT_MISMATCH', 403);
		}
		$id = $profile['id'] ?? $profile['Id'] ?? null;
		$email = $profile['email'] ?? $profile['Email'] ?? null;
		$key = $profile['key'] ?? $profile['Key'] ?? null;
		$privateKey = $profile['privateKey'] ?? $profile['PrivateKey'] ?? null;
		$status = $profile['_status'] ?? $profile['_Status'] ?? null;
		if (!is_string($id)
			|| !preg_match('/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iD', $id)
			|| !is_string($email) || !filter_var(trim($email), FILTER_VALIDATE_EMAIL)
			|| !is_string($key) || !self::encryptedString($key)
			|| !is_string($privateKey) || !self::encryptedString($privateKey)
			|| $status !== 0) {
			throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
		}
		$now = time();
		return [
			'version' => 1,
			'enabled' => true,
			'challenge' => $challenge,
			'issuedAt' => $now,
			'expiresAt' => $now + 30,
			'nextcloudUserId' => $userId,
			'vaultUserId' => strtolower($id),
			'email' => strtolower(trim($email)),
			'providerUrl' => $provider,
			'keyRevision' => hash('sha256', $key),
		];
	}

	/** Feature availability only; the authenticated SSO/profile checks remain mandatory. */
	public static function isUserEnabled(IConfig $config, string $userId): bool {
		return $userId !== '' && (self::isReleaseEnabled($config) || self::isPilotUserEnabled($config, $userId));
	}

	public static function isReleaseEnabled(IConfig $config): bool {
		return $config->getAppValue('nc_bitwarden', 'zentral_unlock_enabled', 'no') === 'yes';
	}

	/** Old prototype clients remain limited to the original explicit pilot list. */
	public static function isPilotUserEnabled(IConfig $config, string $userId): bool {
		if ($userId === '' || $config->getAppValue(
			'nc_bitwarden', 'zentral_unlock_prototype_enabled', 'no',
		) !== 'yes') {
			return false;
		}
		$users = json_decode($config->getAppValue(
			'nc_bitwarden', 'zentral_unlock_prototype_users', '[]',
		), false, 8);
		if (!is_array($users) || !array_is_list($users)) {
			return false;
		}
		foreach ($users as $candidate) {
			if (!is_string($candidate) || $candidate === '') {
				return false;
			}
		}
		return in_array($userId, $users, true);
	}

	private function assertSsoSession(string $fingerprint, string $userId): string {
		$id = $this->session->get('bw_sso_login_id');
		$proof = $this->session->get('bw_sso_provider_fingerprint');
		$provider = $this->session->get('bw_provider_fingerprint');
		$token = $this->session->get('bw_access_token');
		$owner = $this->session->get('bw_sso_nextcloud_user_id');
		if (!is_string($id) || !preg_match('/^[a-f0-9]{64}$/D', $id)
			|| !is_string($proof) || !hash_equals($fingerprint, $proof)
			|| !is_string($provider) || !hash_equals($fingerprint, $provider)
			|| !is_string($token) || trim($token) === ''
			|| !is_string($owner) || !hash_equals($userId, $owner)) {
			throw new \RuntimeException('SESSION_LOCKED', 401);
		}
		return $id;
	}

	private static function encryptedString(string $value): bool {
		return strlen($value) <= 32768
			&& preg_match('/^2\.[A-Za-z0-9+\/=]+\|[A-Za-z0-9+\/=]+\|[A-Za-z0-9+\/=]+$/D', $value) === 1;
	}

	public static function canonicalProvider(mixed $url): string {
		$parts = is_string($url) ? parse_url(trim($url)) : false;
		if ($parts === false || strtolower($parts['scheme'] ?? '') !== 'https'
			|| empty($parts['host']) || isset($parts['user']) || isset($parts['pass'])
			|| isset($parts['query']) || isset($parts['fragment'])
			|| preg_match('/[\\\\\s%]/', (string)$url)
			|| preg_match('~(?:^|/)\.{1,2}(?:/|$)~', $parts['path'] ?? '')) {
			throw new \RuntimeException('ACCOUNT_MISMATCH', 403);
		}
		$port = isset($parts['port']) && $parts['port'] !== 443 ? ':' . $parts['port'] : '';
		return 'https://' . strtolower($parts['host']) . $port . rtrim($parts['path'] ?? '', '/');
	}
}
