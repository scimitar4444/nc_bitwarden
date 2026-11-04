<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\Service;

use OCP\Http\Client\IClientService;
use OCP\Http\Client\IResponse;
use OCP\IConfig;
use OCP\ISession;

/** Fixed-route pilot adapter. No caller-selected URLs, headers or cookies. */
final class ZentralSsoRelayService {
	public const PROVIDER = 'https://pw.mission-leben.de';
	public const PRIVATE_CALLBACK = self::PROVIDER . '/identity/connect/oidc-signin';
	public const AUTHORIZE = 'https://id.mission-leben.de/application/o/authorize/';
	public const ISSUER = 'https://id.mission-leben.de/application/o/vaultwarden/';
	private const TTL = 600;
	private const OPTIONS = [
		'allow_redirects' => false, 'http_errors' => false, 'verify' => true,
		'timeout' => 20, 'connect_timeout' => 10,
	];

	public function __construct(
		private IConfig $config,
		private ISession $session,
		private UserSettingsService $settings,
		private SsoService $sso,
		private IClientService $http,
	) {
	}

	public static function isPrototypeClient(string $agent): bool {
		return preg_match('~(?:^|\s)MissionLebenPortal/[0-9]+\.[0-9]+\.[0-9]+-warden-prototype(?:\s|$)~', $agent) === 1
			&& preg_match('~(?:^|\s)MissionLebenMode/personal(?:\s|$)~', $agent) === 1;
	}

	private function assertClient(string $uid, string $agent): void {
		if ($uid === '') {
			throw new \RuntimeException('SESSION_LOCKED', 401);
		}
		if (!ZentralUnlockContextService::isUserEnabled($this->config, $uid)
			|| $this->config->getAppValue('nc_bitwarden', 'zentral_sso_relay_enabled', 'no') !== 'yes'
			|| !self::isPrototypeClient($agent)
			|| preg_match('~(?:^|\s)MissionLebenWardenRelay/1(?:\s|$)~', $agent) !== 1) {
			throw new \RuntimeException('FEATURE_DISABLED', 403);
		}
		$this->settings->assertProviderAccessAllowed($uid);
		$s = $this->settings->getSettings($uid);
		$urls = $this->settings->getApiUrls($uid);
		if (($s['sso_enabled'] ?? false) !== true || ($s['server_type'] ?? '') !== 'selfhosted'
			|| ($s['custom_url'] ?? '') !== self::PROVIDER
			|| ($urls['identity'] ?? '') !== self::PROVIDER . '/identity'
			|| ($urls['api'] ?? '') !== self::PROVIDER . '/api') {
			throw new \RuntimeException('ACCOUNT_MISMATCH', 403);
		}
	}

	public function start(string $uid, string $agent, mixed $version): string {
		$this->assertClient($uid, $agent);
		if ($version !== 1) {
			throw new \RuntimeException('INVALID_REQUEST', 400);
		}
		try {
			$authorization = $this->sso->createAuthorizationUrl($uid);
			$own = self::query($authorization, self::PROVIDER . '/identity/connect/authorize');
			if (($own['client_id'] ?? '') !== 'web' || ($own['redirect_uri'] ?? '') !== self::PROVIDER . '/sso-connector.html'
				|| !preg_match('/^warden_nc\.[A-Za-z0-9_-]{43}$/D', $own['state'] ?? '')
				|| !preg_match('/^[A-Za-z0-9_-]{43}$/D', $own['code_challenge'] ?? '')
				|| ($own['code_challenge_method'] ?? '') !== 'S256') {
				throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
			}
			$created = time();
			$response = $this->http->newClient()->get($authorization, self::OPTIONS);
			$location = self::location($response);
			$auth = self::query($location, self::AUTHORIZE);
			$allowed = ['client_id', 'redirect_uri', 'response_type', 'response_mode', 'state', 'nonce',
				'scope', 'code_challenge', 'code_challenge_method', 'prompt', 'login_hint', 'max_age', 'acr_values', 'display'];
			if (array_diff(array_keys($auth), $allowed)
				|| ($auth['redirect_uri'] ?? '') !== self::PRIVATE_CALLBACK
				|| ($auth['response_type'] ?? '') !== 'code'
				|| ($auth['response_mode'] ?? 'query') !== 'query'
				|| ($auth['state'] ?? '') !== base64_encode($own['state'])
				|| !self::ascii($auth['client_id'] ?? '', 256)
				|| !self::ascii($auth['nonce'] ?? '', 512)
				|| !in_array('openid', explode(' ', $auth['scope'] ?? ''), true)
				|| (isset($auth['code_challenge']) !== isset($auth['code_challenge_method']))
				|| (isset($auth['code_challenge']) && ($auth['code_challenge'] !== $own['code_challenge'] || $auth['code_challenge_method'] !== 'S256'))) {
				throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
			}
			$cookie = self::bindingCookie($response);
			$this->assertClient($uid, $agent);
			$this->sso->assertAuthorizationFlow($uid, $own['state']);
			$this->session->set(SsoService::RELAY_SESSION_KEY, [
				'uid' => $uid, 'provider' => self::PROVIDER, 'created' => $created,
				'state' => $own['state'], 'oidcState' => $auth['state'], 'cookie' => $cookie['value'],
				'expires' => $created + $cookie['maxAge'],
			]);
			return $location;
		} catch (\Throwable $error) {
			$this->sso->cancelAuthorization();
			// Do not include provider exceptions, URL queries or cookies in errors.
			throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
		}
	}

	/** The controller holds UseSession throughout claim + exchange, preventing replay. */
	public function complete(string $uid, string $agent, string $body): array {
		$this->assertClient($uid, $agent);
		$data = self::callbackFields($body);
		$flow = $this->session->get(SsoService::RELAY_SESSION_KEY);
		if (!is_array($flow) || ($flow['uid'] ?? '') !== $uid || ($flow['provider'] ?? '') !== self::PROVIDER
			|| !is_int($flow['created'] ?? null) || $flow['created'] > time() || time() - $flow['created'] > self::TTL
			|| !is_int($flow['expires'] ?? null) || $flow['expires'] <= time() || $flow['expires'] > $flow['created'] + self::TTL
			|| !is_string($flow['oidcState'] ?? null) || !hash_equals($flow['oidcState'], $data['state'])
			|| !is_string($flow['state'] ?? null) || base64_encode($flow['state']) !== $flow['oidcState']
			|| !is_string($flow['cookie'] ?? null) || !preg_match('/^[A-Za-z0-9_-]{43}$/D', $flow['cookie'])) {
			throw new \RuntimeException('INVALID_REQUEST', 400);
		}
		$this->sso->assertAuthorizationFlow($uid, $flow['state']);
		// Consume before external work. Failure requires a fresh explicit login.
		$this->session->remove(SsoService::RELAY_SESSION_KEY);
		if (isset($data['error'])) {
			$this->sso->cancelAuthorization();
			return ['status' => 'error'];
		}
		try {
			$query = http_build_query(['code' => $data['code'], 'state' => $data['state']], '', '&', PHP_QUERY_RFC3986);
			$response = $this->http->newClient()->get(self::PRIVATE_CALLBACK . '?' . $query, array_merge(self::OPTIONS, [
				'headers' => ['Cookie' => 'VW_SSO_BINDING=' . $flow['cookie']],
			]));
			$final = self::query(self::location($response), self::PROVIDER . '/sso-connector.html');
			if (array_diff(array_keys($final), ['code', 'state', 'scope', 'iss'])
				|| ($final['code'] ?? '') !== $data['code'] || ($final['state'] ?? '') !== $flow['state']
				|| ($final['iss'] ?? '') !== self::PROVIDER || ($final['scope'] ?? '') !== 'api offline_access') {
				throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
			}
			$this->assertClient($uid, $agent);
			return $this->sso->complete($uid, $final['code'], $final['state']);
		} catch (\Throwable $error) {
			$this->sso->cancelAuthorization();
			throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
		}
	}

	public static function callbackFields(string $body): array {
		$data = self::form($body);
		if (array_diff(array_keys($data), ['code', 'state', 'error', 'error_description', 'iss'])
			|| !self::ascii($data['state'] ?? '', 512)
			|| isset($data['code']) === isset($data['error'])
			|| (isset($data['code']) && (!self::ascii($data['code'], 2048) || isset($data['error_description'])))
			|| (isset($data['error']) && preg_match('/^[A-Za-z0-9_]{1,128}$/D', $data['error']) !== 1)
			|| (isset($data['error_description']) && preg_match('/^[^\p{C}]{0,512}$/uD', $data['error_description']) !== 1)
			|| (isset($data['iss']) && $data['iss'] !== self::ISSUER)) {
			throw new \RuntimeException('INVALID_REQUEST', 400);
		}
		return $data;
	}

	/** Strict single-valued form decoding, also used for trusted redirect headers. */
	private static function form(string $body): array {
		if ($body === '' || strlen($body) > 8192 || preg_match('/[\x00-\x20\x7f]/', $body) || preg_match('/%(?![A-Fa-f0-9]{2})/', $body)) {
			throw new \RuntimeException('INVALID_REQUEST', 400);
		}
		$result = [];
		foreach (explode('&', $body) as $part) {
			$pair = explode('=', $part, 2);
			if (count($pair) !== 2) {
				throw new \RuntimeException('INVALID_REQUEST', 400);
			}
			[$name, $value] = $pair;
			$name = urldecode($name);
			$value = urldecode($value);
			if (preg_match('/^[a-z_]+$/D', $name) !== 1 || array_key_exists($name, $result)
				|| preg_match('//u', $value) !== 1 || preg_match('/[\x00-\x1f\x7f]/', $value)) {
				throw new \RuntimeException('INVALID_REQUEST', 400);
			}
			$result[$name] = $value;
		}
		return $result;
	}

	private static function ascii(string $value, int $max): bool {
		return strlen($value) <= $max && preg_match('/^[\x21-\x7e]+$/D', $value) === 1;
	}

	private static function query(string $url, string $base): array {
		if (!str_starts_with($url, $base . '?') || str_contains($url, '#')) {
			throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
		}
		return self::form(substr($url, strlen($base) + 1));
	}

	private static function headers(IResponse $response, string $name): array {
		$values = [];
		foreach ($response->getHeaders() as $key => $value) {
			if (strtolower((string)$key) !== $name) {
				continue;
			}
			foreach (is_array($value) ? $value : [$value] as $header) {
				if (!is_string($header) || preg_match('/[\r\n]/', $header)) {
					throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
				}
				$values[] = $header;
			}
		}
		return $values;
	}

	private static function location(IResponse $response): string {
		$headers = self::headers($response, 'location');
		if (!in_array($response->getStatusCode(), [302, 303, 307], true) || count($headers) !== 1) {
			throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
		}
		return $headers[0];
	}

	/** @return array{value: string, maxAge: int} */
	private static function bindingCookie(IResponse $response): array {
		$bindings = [];
		foreach (self::headers($response, 'set-cookie') as $line) {
			$parts = array_map('trim', explode(';', $line));
			$cookie = array_shift($parts);
			if (!str_starts_with($cookie, 'VW_SSO_BINDING=')) {
				continue;
			}
			$value = substr($cookie, strlen('VW_SSO_BINDING='));
			$attributes = [];
			foreach ($parts as $attribute) {
				$pair = explode('=', $attribute, 2);
				$key = strtolower($pair[0]);
				$attributeValue = $pair[1] ?? true;
				if (array_key_exists($key, $attributes)) {
					throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
				}
				$attributes[$key] = $attributeValue;
			}
			$maxAge = $attributes['max-age'] ?? null;
			if (!preg_match('/^[A-Za-z0-9_-]{43}$/D', $value)
				|| rtrim(strtr(base64_encode((string)base64_decode(strtr($value, '-_', '+/') . '=', true)), '+/', '-_'), '=') !== $value
				|| ($attributes['path'] ?? '') !== '/identity/connect/'
				|| ($attributes['secure'] ?? false) !== true || ($attributes['httponly'] ?? false) !== true
				|| strtolower((string)($attributes['samesite'] ?? '')) !== 'lax'
				|| !is_string($maxAge) || !ctype_digit($maxAge)
				|| (int)$maxAge < 1 || (int)$maxAge > self::TTL
				|| (isset($attributes['domain']) && $attributes['domain'] !== 'pw.mission-leben.de')) {
				throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
			}
			$bindings[] = ['value' => $value, 'maxAge' => (int)$maxAge];
		}
		if (count($bindings) !== 1) {
			throw new \RuntimeException('CONTEXT_UNAVAILABLE', 503);
		}
		return $bindings[0];
	}
}
