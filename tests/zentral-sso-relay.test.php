<?php

declare(strict_types=1);

namespace OCP { interface IConfig {
} interface ISession {
} interface IRequest {
} interface IURLGenerator {
} }

namespace OCP\Http\Client { interface IClientService {
} interface IResponse {
} }

namespace Psr\Log { interface LoggerInterface {
} }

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
			public array $data,
			public int $status = 200,
		) {
		}
		public function addHeader(string $name, string $value): void {
			$this->headers[$name] = $value;
		}
	}
	class RedirectResponse {
		public array $headers = [];
		public function __construct(
			public string $url,
			public int $status = 303,
		) {
		}
		public function addHeader(string $name, string $value): void {
			$this->headers[$name] = $value;
		}
	}
}

namespace OCA\NcBitwarden\Service {
	final class UserSettingsService {
		public string $provider = 'https://pw.mission-leben.de';
		public bool $allowed = true;
		public function getSettings(string $id): array {
			return ['sso_enabled' => true, 'server_type' => 'selfhosted', 'custom_url' => $this->provider, 'device_id' => 'synthetic-device'];
		}
		public function getApiUrls(string $id): array {
			return ['identity' => $this->provider . '/identity', 'api' => $this->provider . '/api'];
		}
		public function assertProviderAccessAllowed(string $id): void {
			if (!$this->allowed) {
				throw new \RuntimeException('ACCOUNT_MISMATCH', 403);
			}
		}
		public function getNewSsoPasswordPolicy(): array {
			return [];
		}
	}
}

namespace {
	use OCA\NcBitwarden\Service\SsoService;
	use OCA\NcBitwarden\Service\ZentralSsoRelayService as Relay;

	require __DIR__ . '/../lib/Service/SsoAccountStateDetector.php';
	require __DIR__ . '/../lib/Service/SsoService.php';
	require __DIR__ . '/../lib/Service/ZentralUnlockContextService.php';
	require __DIR__ . '/../lib/Service/ZentralNativeClient.php';
	require __DIR__ . '/../lib/Service/ZentralSsoRelayService.php';
	require __DIR__ . '/../lib/Controller/SsoController.php';
	require __DIR__ . '/../lib/Controller/SsoRelayController.php';

	const AGENT = 'Mozilla/5.0 MissionLebenPortal/0.25.3-warden-prototype MissionLebenMode/personal MissionLebenWardenRelay/1';
	const RELEASE_AGENT = 'MissionLebenPortal/0.26.0 MissionLebenBuild/111 MissionLebenMode/personal MissionLebenEnrollment/personal-employee MissionLebenWardenRelay/1 MissionLebenWardenNative/1 MissionLebenWardenResume/1';
	final class RelayConfig implements \OCP\IConfig {
		public array $values = ['zentral_unlock_prototype_enabled' => 'yes', 'zentral_unlock_prototype_users' => '["nc-staff","nc-other"]', 'zentral_sso_relay_enabled' => 'yes'];
		public function getAppValue(string $app, string $key, string $default): string {
			return $this->values[$key] ?? $default;
		}
	}
	final class RelaySession implements \OCP\ISession {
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
	final class RelayResponse implements \OCP\Http\Client\IResponse {
		public function __construct(
			public array $headers = [],
			public int $status = 307,
			public array $data = [],
		) {
		}
		public function getHeaders(): array {
			return $this->headers;
		}
		public function getStatusCode(): int {
			return $this->status;
		}
		public function getBody(): string {
			return json_encode($this->data, JSON_THROW_ON_ERROR);
		}
	}
	final class RelayHttp implements \OCP\Http\Client\IClientService {
		public array $calls = [];
		public array $own = [];
		public mixed $startMutation = null;
		public mixed $callbackMutation = null;
		public bool $fail = false;
		public bool $twoFactor = false;
		public bool $initialized = true;
		public function newClient(): self {
			return $this;
		}
		public static function cookie(): string {
			return rtrim(strtr(base64_encode(str_repeat("\x01", 32)), '+/', '-_'), '=');
		}
		public function get(string $url, array $options): RelayResponse {
			$this->calls[] = ['GET', $url, $options];
			if (str_starts_with($url, Relay::PROVIDER . '/identity/connect/authorize?')) {
				check($options['allow_redirects'] === false && $options['verify'] === true, 'No redirect following or TLS downgrade');
				parse_str(parse_url($url, PHP_URL_QUERY), $this->own);
				$query = ['redirect_uri' => Relay::PRIVATE_CALLBACK, 'client_id' => 'synthetic-oidc-client',
					'response_type' => 'code', 'scope' => 'openid email profile', 'nonce' => 'synthetic-nonce',
					'state' => base64_encode($this->own['state']), 'code_challenge' => $this->own['code_challenge'], 'code_challenge_method' => 'S256'];
				$r = new RelayResponse(['Location' => [Relay::AUTHORIZE . '?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986)],
					'Set-Cookie' => ['VW_SSO_BINDING=' . self::cookie() . '; Path=/identity/connect/; Max-Age=600; Secure; HttpOnly; SameSite=Lax']]);
				if ($this->startMutation) {
					($this->startMutation)($r, $query);
				}
				return $r;
			}
			if (str_starts_with($url, Relay::PRIVATE_CALLBACK . '?')) {
				check($options['allow_redirects'] === false && $options['verify'] === true, 'Private callback stays private and verifies TLS');
				check($options['headers'] === ['Cookie' => 'VW_SSO_BINDING=' . self::cookie()], 'Only server-held binding cookie');
				parse_str(parse_url($url, PHP_URL_QUERY), $q);
				check(array_keys($q) === ['code', 'state'] && $q['state'] === base64_encode($this->own['state']), 'Narrow private callback fields');
				if ($this->fail) {
					throw new \RuntimeException('synthetic-secret-upstream-body');
				}
				$final = ['code' => $q['code'], 'state' => $this->own['state'], 'scope' => 'api offline_access', 'iss' => Relay::PROVIDER];
				$r = new RelayResponse(['Location' => [Relay::PROVIDER . '/sso-connector.html?' . http_build_query($final, '', '&', PHP_QUERY_RFC3986)]]);
				if ($this->callbackMutation) {
					($this->callbackMutation)($r, $final);
				}
				return $r;
			}
			check($url === Relay::PROVIDER . '/api/accounts/profile', 'No arbitrary GET destination');
			return new RelayResponse([], 200, ['_status' => $this->initialized ? 0 : 1, 'email' => 'staff@example.test', 'key' => $this->initialized ? '2.synthetic-key' : null,
				'privateKey' => $this->initialized ? '2.synthetic-private' : null, 'accountKeys' => $this->initialized ? ['publicKeyEncryptionKeyPair' => ['publicKey' => 'synthetic-public']] : null]);
		}
		public function post(string $url, array $options): RelayResponse {
			$this->calls[] = ['POST', $url, $options];
			check($url === Relay::PROVIDER . '/identity/connect/token', 'No arbitrary token endpoint');
			$form = $options['form_params'];
			check($form['grant_type'] === 'authorization_code', 'Original authorization code grant');
			check(rtrim(strtr(base64_encode(hash('sha256', $form['code_verifier'], true)), '+/', '-_'), '=') === $this->own['code_challenge'], 'Original PKCE verifier reaches token endpoint');
			if ($this->twoFactor && !isset($form['twoFactorToken'])) {
				throw new RelayTokenError();
			}
			return new RelayResponse([], 200, ['access_token' => 'synthetic-token', 'refresh_token' => 'synthetic-refresh', 'expires_in' => 3600,
				'Key' => $this->initialized ? '2.synthetic-key' : null, 'PrivateKey' => $this->initialized ? '2.synthetic-private' : null,
				'UserDecryptionOptions' => ['HasMasterPassword' => $this->initialized, 'MasterPasswordUnlock' => $this->initialized ? ['Salt' => 'staff@example.test'] : null]]);
		}
	}
	final class RelayTokenError extends \RuntimeException {
		public function getResponse(): RelayResponse {
			return new RelayResponse([], 400, ['TwoFactorProviders' => [0]]);
		}
	}
	final class RelayRequest implements \OCP\IRequest {
		public function __construct(
			public string $agent,
			public mixed $version = null,
		) {
		}
		public function getHeader(string $key): string {
			return $key === 'User-Agent' ? $this->agent : 'application/x-www-form-urlencoded';
		}
		public function getParam(string $key, mixed $default = null): mixed {
			return $key === 'ssoRelayVersion' ? $this->version : $default;
		}
	}
	final class RelayUrlGenerator implements \OCP\IURLGenerator {
	}
	final class RelayLogger implements \Psr\Log\LoggerInterface {
		public function error(...$args): void {
			throw new \RuntimeException('Unexpected log');
		}
	}
	function check(bool $ok, string $message): void {
		if (!$ok) {
			throw new \RuntimeException($message);
		}
	}
	function fixture(): array {
		$c = new RelayConfig();
		$s = new RelaySession();
		$settings = new \OCA\NcBitwarden\Service\UserSettingsService();
		$http = new RelayHttp();
		$sso = new SsoService($http, $s, $settings);
		return [new Relay($c, $s, $settings, $sso, $http), $c, $s, $settings, $http, $sso];
	}
	function body(RelaySession $session, array $extra = []): string {
		return http_build_query(array_merge(['code' => 'synthetic-oidc-code', 'state' => $session->get(SsoService::RELAY_SESSION_KEY)['oidcState']], $extra), '', '&', PHP_QUERY_RFC3986);
	}
	function denied(callable $f, string $code = 'INVALID_REQUEST', int $status = 400): void {
		try {
			$f();
		} catch (\RuntimeException $e) {
			check($e->getMessage() === $code && $e->getCode() === $status && $e->getPrevious() === null, 'Safe failure without upstream detail');
			return;
		}
		throw new \RuntimeException('Expected rejection');
	}
	$passed = 0;
	function run(string $name, callable $f): void {
		global $passed;
		try {
			$f();
			$passed++;
		} catch (\Throwable $e) {
			throw new \RuntimeException($name . ': ' . $e->getMessage(), 0, $e);
		}
	}

	run('full relay retains cookie, state, PKCE, token and initialized account detection', function () {
		[$r,,$s,,$http,$sso] = fixture();
		$url = $r->start('nc-staff', AGENT, 1);
		check(str_starts_with($url, Relay::AUTHORIZE . '?') && !str_contains($url, RelayHttp::cookie()), 'Only real Authentik URL leaves backend');
		$post = body($s, ['iss' => Relay::ISSUER]);
		check($r->complete('nc-staff', AGENT, $post) === ['status' => 'complete'], 'Complete normal SSO');
		check($s->get(SsoService::RELAY_SESSION_KEY) === null && $s->get('bw_sso_nextcloud_user_id') === 'nc-staff', 'Relay consumed, verified SSO marker retained');
		$result = $sso->consumeResult();
		check($result['requiresMasterPasswordSetup'] === false, 'Existing vault never reinitialized');
		$count = count($http->calls);
		denied(fn () => $r->complete('nc-staff', AGENT, $post));
		check(count($http->calls) === $count, 'Replay causes no provider call');
	});
	run('regular release relay retains complete SSO without prior vault context or a new role claim', function () {
		[$r,$c,$s,,$http] = fixture();
		$c->values['zentral_unlock_enabled'] = 'yes';
		$c->values['zentral_unlock_prototype_users'] = '[]';
		$c->values['zentral_unlock_prototype_enabled'] = 'no';
		$r->start('nc-staff', RELEASE_AGENT, 1);
		check($r->complete('nc-staff', RELEASE_AGENT, body($s)) === ['status' => 'complete'], 'Own regular SSO completes');
		check($s->get('bw_sso_nextcloud_user_id') === 'nc-staff', 'Same owner binding');
	});
	foreach ([AGENT, str_replace('Enrollment/personal-employee', 'Enrollment/shared-account-handset', RELEASE_AGENT), str_replace('Native/1', 'Native/2', RELEASE_AGENT)] as $agent) {
		run('regular rollout cannot widen old prototype list or trust unsupported profile markers', function () use ($agent) {
			[$r,$c,,, $http] = fixture();
			$c->values['zentral_unlock_enabled'] = 'yes';
			$c->values['zentral_unlock_prototype_users'] = '[]';
			denied(fn () => $r->start('nc-staff', $agent, 1), 'FEATURE_DISABLED', 403);
			check(!$http->calls, 'No provider fallback or extra access');
		});
	}
	foreach (['zentral_sso_relay_enabled', 'zentral_unlock_prototype_enabled', 'zentral_unlock_prototype_users'] as $key) {
		run('missing explicit flag/scope ' . $key, function () use ($key) {
			[$r,$c,,, $h] = fixture();
			unset($c->values[$key]);
			denied(fn () => $r->start('nc-staff', AGENT, 1), 'FEATURE_DISABLED', 403);
			check(!$h->calls, 'No upstream request');
		});
	}
	foreach (['Mozilla/5.0', str_replace(' MissionLebenWardenRelay/1', '', AGENT), str_replace('/personal', '/shared', AGENT), str_replace('Relay/1', 'Relay/2', AGENT)] as $agent) {
		run('ineligible client', function () use ($agent) {
			[$r,,,, $h] = fixture();
			denied(fn () => $r->start('nc-staff', $agent, 1), 'FEATURE_DISABLED', 403);
			check(!$h->calls, 'No HTTP');
		});
	}
	foreach ([null, '1', 0, 2, true] as $version) {
		run('explicit protocol required', function () use ($version) {
			[$r,,,, $h] = fixture();
			denied(fn () => $r->start('nc-staff', AGENT, $version));
			check(!$h->calls, 'No HTTP');
		});
	}
	run('unlisted and unauthenticated users', function () {
		[$r,,,, $h] = fixture();
		denied(fn () => $r->start('unlisted', AGENT, 1), 'FEATURE_DISABLED', 403);
		denied(fn () => $r->start('', AGENT, 1), 'SESSION_LOCKED', 401);
		check(!$h->calls, 'No HTTP');
	});
	run('TOTP remains on the existing token flow after the private callback', function () {
		[$r,,$s,,$h,$sso] = fixture();
		$h->twoFactor = true;
		$r->start('nc-staff', AGENT, 1);
		check($r->complete('nc-staff', AGENT, body($s))['status'] === 'two_factor_required', 'TOTP required');
		check($s->get(SsoService::RELAY_SESSION_KEY) === null && $s->get('warden_sso_verifier') !== null, 'Relay claimed; PKCE remains for TOTP');
		check($sso->completeTwoFactor('nc-staff', '123456')['status'] === 'complete', 'Existing TOTP exchange');
	});
	run('new SSO account still enters existing master-password onboarding', function () {
		[$r,,$s,,$h,$sso] = fixture();
		$h->initialized = false;
		$r->start('nc-staff', AGENT, 1);
		check($r->complete('nc-staff', AGENT, body($s))['status'] === 'complete', 'Authenticated new account');
		check($sso->consumeResult()['requiresMasterPasswordSetup'] === true, 'Onboarding remains mandatory');
	});
	run('provider without OIDC PKCE still retains original client verifier', function () {
		[$r,,$s,,$h] = fixture();
		$h->startMutation = function ($response, $query) {
			unset($query['code_challenge'], $query['code_challenge_method']);
			$response->headers['Location'] = [Relay::AUTHORIZE . '?' . http_build_query($query)];
		};
		$r->start('nc-staff', AGENT, 1);
		check($r->complete('nc-staff', AGENT, body($s))['status'] === 'complete', 'Vaultwarden verifies client PKCE even without provider PKCE');
	});
	run('provider change', function () {
		[$r,,, $settings,$h] = fixture();
		$settings->provider = 'https://other.example.test';
		denied(fn () => $r->start('nc-staff', AGENT, 1), 'ACCOUNT_MISMATCH', 403);
		check(!$h->calls, 'No arbitrary host');
	});
	foreach ([
		['redirect_uri', 'https://evil.test/callback'], ['response_type', 'token'], ['response_mode', 'form_post'], ['state', 'other-state'],
		['nonce', ''], ['scope', 'email'], ['code_challenge', 'wrong'], ['code_challenge_method', 'plain'], ['unexpected', 'injected'],
	] as [$key,$value]) {
		run('unsafe Authentik authorization ' . $key, function () use ($key, $value) {
			[$r,,$s,,$h] = fixture();
			$h->startMutation = function ($response, $query) use ($key, $value) {
				$query[$key] = $value;
				$response->headers['Location'] = [Relay::AUTHORIZE . '?' . http_build_query($query)];
			};
			denied(fn () => $r->start('nc-staff', AGENT, 1), 'CONTEXT_UNAVAILABLE', 503);
			check($s->get(SsoService::RELAY_SESSION_KEY) === null, 'No pending relay');
		});
	}
	foreach (['https://evil.test/?state=x', Relay::AUTHORIZE . '?state=x&state=y', Relay::AUTHORIZE . '?state=x#fragment'] as $url) {
		run('redirect target cannot become proxy', function () use ($url) {
			[$r,,,, $h] = fixture();
			$h->startMutation = fn ($response) => $response->headers['Location'] = [$url];
			denied(fn () => $r->start('nc-staff', AGENT, 1), 'CONTEXT_UNAVAILABLE', 503);
			check(count($h->calls) === 1, 'No redirect followed');
		});
	}
	foreach (['', 'VW_SSO_BINDING=bad; Path=/identity/connect/; Secure; HttpOnly; SameSite=Lax; Max-Age=600',
		'VW_SSO_BINDING=' . 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB' . '; Path=/identity/connect/; Secure; HttpOnly; SameSite=Lax; Max-Age=600'] as $cookie) {
		run('invalid binding cookie', function () use ($cookie) {
			[$r,,,, $h] = fixture();
			$h->startMutation = fn ($response) => $response->headers['Set-Cookie'] = [$cookie];
			denied(fn () => $r->start('nc-staff', AGENT, 1), 'CONTEXT_UNAVAILABLE', 503);
		});
	}
	foreach (['; Secure', '; HttpOnly', '; Max-Age=600', '; Path=/identity/connect/'] as $remove) {
		run('cookie protections retained', function () use ($remove) {
			[$r,,,, $h] = fixture();
			$h->startMutation = fn ($response) => $response->headers['Set-Cookie'][0] = str_replace($remove, '', $response->headers['Set-Cookie'][0]);
			denied(fn () => $r->start('nc-staff', AGENT, 1), 'CONTEXT_UNAVAILABLE', 503);
		});
	}
	foreach (['status', 'multiple-locations', 'duplicate-binding', 'cookie-domain', 'cookie-expiry'] as $kind) {
		run('reject ambiguous upstream response ' . $kind, function () use ($kind) {
			[$r,,,, $h] = fixture();
			$h->startMutation = function ($response) use ($kind) {
				if ($kind === 'status') {
					$response->status = 200;
				} elseif ($kind === 'multiple-locations') {
					$response->headers['Location'][] = $response->headers['Location'][0];
				} elseif ($kind === 'duplicate-binding') {
					$response->headers['Set-Cookie'][] = $response->headers['Set-Cookie'][0];
				} elseif ($kind === 'cookie-domain') {
					$response->headers['Set-Cookie'][0] .= '; Domain=evil.test';
				} else {
					$response->headers['Set-Cookie'][0] = str_replace('Max-Age=600', 'Max-Age=601', $response->headers['Set-Cookie'][0]);
				}
			};
			denied(fn () => $r->start('nc-staff', AGENT, 1), 'CONTEXT_UNAVAILABLE', 503);
		});
	}
	foreach (['code=a&code=b&state=x', 'code=a&state=x&state=y', 'code=a&state=x&url=https%3A%2F%2Fevil.test',
		'code=a&state=x&cookie=stolen', 'code[]=a&state=x', 'code=a&state=%ZZ', 'code=a%0D%0A&state=x',
		'code=a&state=x&error=denied', 'state=x', 'error=denied&state=x&iss=https%3A%2F%2Fevil.test',
		'code=a&state=x&error_description=description', str_repeat('x', 8193)] as $post) {
		run('strict callback form', function () use ($post) {
			denied(fn () => Relay::callbackFields($post));
		});
	}
	foreach (['uid', 'provider', 'created', 'expires', 'state', 'oidcState'] as $field) {
		run('session and flow binding ' . $field, function () use ($field) {
			[$r,,$s,,$h] = fixture();
			$r->start('nc-staff', AGENT, 1);
			$post = body($s);
			$flow = $s->get(SsoService::RELAY_SESSION_KEY);
			$flow[$field] = in_array($field, ['created', 'expires'], true) ? time() - 601 : 'wrong';
			$s->set(SsoService::RELAY_SESSION_KEY, $flow);
			$count = count($h->calls);
			denied(fn () => $r->complete('nc-staff', AGENT, $post));
			check(count($h->calls) === $count, 'Reject before provider');
		});
	}
	foreach ([['code' => str_repeat('a', 2049), 'state' => 'x'], ['code' => 'a', 'state' => str_repeat('s', 513)],
		['error' => str_repeat('e', 129), 'state' => 'x'], ['error' => 'denied', 'state' => 'x', 'error_description' => str_repeat('d', 513)]] as $data) {
		run('callback decoded field bounds', fn () => denied(fn () => Relay::callbackFields(http_build_query($data))));
	}
	run('server cookie jar honors shorter upstream Max-Age', function () {
		[$r,,$s,,$h] = fixture();
		$h->startMutation = fn ($response) => $response->headers['Set-Cookie'][0] = str_replace('Max-Age=600', 'Max-Age=300', $response->headers['Set-Cookie'][0]);
		$r->start('nc-staff', AGENT, 1);
		$flow = $s->get(SsoService::RELAY_SESSION_KEY);
		check($flow['expires'] - $flow['created'] === 300, 'No extension of provider cookie lifetime');
	});
	run('different authenticated allowed user cannot claim the flow', function () {
		[$r,,$s,,$h] = fixture();
		$r->start('nc-staff', AGENT, 1);
		$count = count($h->calls);
		denied(fn () => $r->complete('nc-other', AGENT, body($s)));
		check(count($h->calls) === $count, 'No HTTP');
	});
	run('another NC session has no relay record', function () {
		[$r,,$s,,$h] = fixture();
		$r->start('nc-staff', AGENT, 1);
		$post = body($s);
		[$other] = fixture();
		denied(fn () => $other->complete('nc-staff', AGENT, $post));
	});
	run('error callback is one-use and never forwards untrusted description', function () {
		[$r,,$s,,$h] = fixture();
		$r->start('nc-staff', AGENT, 1);
		$count = count($h->calls);
		$post = http_build_query(['error' => 'access_denied', 'state' => $s->get(SsoService::RELAY_SESSION_KEY)['oidcState'], 'error_description' => 'synthetic-private-provider-detail', 'iss' => Relay::ISSUER]);
		check($r->complete('nc-staff', AGENT, $post) === ['status' => 'error'], 'Safe cancellation');
		check(count($h->calls) === $count && $s->get(SsoService::RELAY_SESSION_KEY) === null, 'No error proxy or replay');
	});
	run('provider failure consumes flow and hides response detail', function () {
		[$r,,$s,,$h] = fixture();
		$r->start('nc-staff', AGENT, 1);
		$h->fail = true;
		$post = body($s);
		denied(fn () => $r->complete('nc-staff', AGENT, $post), 'CONTEXT_UNAVAILABLE', 503);
		check($s->get(SsoService::RELAY_SESSION_KEY) === null, 'No unsafe retry');
		denied(fn () => $r->complete('nc-staff', AGENT, $post));
	});
	foreach (['code', 'state', 'scope', 'iss'] as $key) {
		run('connector response binding ' . $key, function () use ($key) {
			[$r,,$s,,$h] = fixture();
			$r->start('nc-staff', AGENT, 1);
			$h->callbackMutation = function ($response, $final) use ($key) {
				$final[$key] = 'wrong';
				$response->headers['Location'] = [Relay::PROVIDER . '/sso-connector.html?' . http_build_query($final)];
			};
			denied(fn () => $r->complete('nc-staff', AGENT, body($s)), 'CONTEXT_UNAVAILABLE', 503);
			check(count(array_filter($h->calls, fn ($c) => $c[0] === 'POST')) === 0, 'No token exchange on bad connector');
		});
	}
	run('new login, cancellation and logout clear server cookie state', function () {
		foreach (['createAuthorizationUrl', 'cancelAuthorization', 'logout'] as $method) {
			[$r,,$s,,,$sso] = fixture();
			$r->start('nc-staff', AGENT, 1);
			$method === 'createAuthorizationUrl' ? $sso->$method('nc-staff') : $sso->$method();
			check($s->get(SsoService::RELAY_SESSION_KEY) === null, 'Stale cookie removed');
		}
	});
	run('ordinary browser keeps existing internal SSO, old native fails closed', function () {
		foreach ([['Mozilla/5.0', null, 200], ['Mozilla/5.0 MissionLebenPortal/0.25.3 MissionLebenMode/personal', null, 403], [str_replace(' MissionLebenWardenRelay/1', '', AGENT), null, 403], [AGENT, null, 400], [AGENT, 1, 200]] as [$agent,$version,$status]) {
			[$r,,,,$h,$sso] = fixture();
			$controller = new \OCA\NcBitwarden\Controller\SsoController('nc_bitwarden', new RelayRequest($agent, $version), $sso, new RelayUrlGenerator(), new RelayLogger(), 'nc-staff', $r);
			$response = $controller->start();
			check($response->status === $status, 'Start response');
			if ($agent === 'Mozilla/5.0') {
				check(str_starts_with($response->data['url'], Relay::PROVIDER . '/identity/connect/authorize?') && !$h->calls, 'Original browser route');
			} elseif ($status === 200) {
				check($response->data['ssoRelayVersion'] === 1 && $response->headers['Cache-Control'] === 'no-store', 'Relay contract');
			} else {
				check(!isset($response->data['url']) && !$h->calls, 'No private fallback');
			}
		}
	});
	run('callback is authenticated POST, state-based CSRF exception stays isolated', function () {
		$routes = require __DIR__ . '/../appinfo/routes.php';
		$callback = array_values(array_filter($routes['routes'], fn ($r) => $r['name'] === 'sso_relay#callback'));
		check(count($callback) === 1 && $callback[0]['verb'] === 'POST' && $callback[0]['url'] === '/sso/relay/callback', 'No GET or generic relay');
		$m = new \ReflectionMethod(\OCA\NcBitwarden\Controller\SsoRelayController::class, 'callback');
		$names = array_map(fn ($a) => $a->getName(), $m->getAttributes());
		check(in_array('OCP\\AppFramework\\Http\\Attribute\\UseSession', $names) && in_array('OCP\\AppFramework\\Http\\Attribute\\NoCSRFRequired', $names) && !in_array('OCP\\AppFramework\\Http\\Attribute\\PublicPage', $names), 'Session lock and NC login required');
		$start = new \ReflectionMethod(\OCA\NcBitwarden\Controller\SsoController::class, 'start');
		check(!$start->getAttributes('OCP\\AppFramework\\Http\\Attribute\\NoCSRFRequired'), 'Normal NC requesttoken stays required for start');
	});
	echo "Zentral SSO relay: {$passed} security cases passed.\n";
}
