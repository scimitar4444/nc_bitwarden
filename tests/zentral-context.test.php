<?php

declare(strict_types=1);

namespace OCP {
	interface IConfig {
	}
	interface ISession {
	}
	interface IRequest {
	}
	final class Util {
		public static array $scripts = [];
		public static array $styles = [];
		public static function addScript(string $app, string $entry): void {
			self::$scripts[] = $entry;
		}
		public static function addStyle(string $app, string $entry): void {
			self::$styles[] = $entry;
		}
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
	class TemplateResponse {
		public array $headers = [];
		public function __construct(string $app, public string $template, public array $params = []) {
		}
		public function addHeader(string $name, string $value): void {
			$this->headers[$name] = $value;
		}
	}
	class JSONResponse {
		public array $headers = [];
		public function __construct(
			public array $data,
			public int $status = 200,
		) {
		}
		public function addHeader(string $key, string $value): void {
			$this->headers[$key] = $value;
		}
	}
}

namespace OCA\NcBitwarden\Service {
	final class UserSettingsService {
		public int $reads = 0;
		public array $settings = ['sso_enabled' => true, 'server_type' => 'selfhosted', 'custom_url' => 'https://vault.example.test'];
		public function assertProviderAccessAllowed(string $id): void {
		}
		public function getSettings(string $id): array {
			$this->reads++;
			return $this->settings;
		}
		public function getApiUrls(string $id): array {
			return ['identity' => $this->settings['custom_url'] . '/identity', 'api' => $this->settings['custom_url'] . '/api'];
		}
	}
	final class VaultwardenProxyService {
		public int $calls = 0;
		public array $profile = [
			'id' => 'A0000000-0000-4000-8000-000000000001',
			'email' => ' Staff@Example.test ', '_status' => 0,
			'key' => '2.AA==|AQ==|Ag==', 'privateKey' => '2.Aw==|BA==|BQ==',
		];
		public mixed $callback = null;
		public function apiRequest(string $userId, string $method, string $path): array {
			if ($userId !== 'nc-staff' || $method !== 'GET' || $path !== '/accounts/profile') {
				throw new \LogicException('Wrong upstream scope');
			}
			$this->calls++;
			if ($this->callback) {
				($this->callback)();
			}
			return $this->profile;
		}
	}
}

namespace {
	require __DIR__ . '/../lib/Service/ZentralUnlockContextService.php';
	require __DIR__ . '/../lib/Service/ZentralNativeClient.php';
	require __DIR__ . '/../lib/Controller/ZentralUnlockController.php';
	require __DIR__ . '/../lib/AppInfo/AppConstants.php';
	require __DIR__ . '/../lib/Controller/PageController.php';
	final class Config implements \OCP\IConfig {
		public string $flag = 'yes';
		public string $users = '["nc-staff","nc-other"]';
		public string $release = 'no';
		public function getAppValue(string $app, string $key, string $default): string {
			return match ($key) {
				'zentral_unlock_enabled' => $this->release,
				'zentral_unlock_prototype_enabled' => $this->flag,
				'zentral_unlock_prototype_users' => $this->users,
				default => $default,
			};
		}
	}
	final class Session implements \OCP\ISession {
		public array $values;
		public function __construct() {
			$fingerprint = hash('sha256', "https://vault.example.test/identity\nhttps://vault.example.test/api");
			$this->values = ['bw_sso_nextcloud_user_id' => 'nc-staff', 'bw_sso_login_id' => str_repeat('a', 64), 'bw_access_token' => 'synthetic-provider-token', 'bw_provider_fingerprint' => $fingerprint, 'bw_sso_provider_fingerprint' => $fingerprint];
		}
		public function get(string $key): mixed {
			return $this->values[$key] ?? null;
		}
	}
	final class Request implements \OCP\IRequest {
		public function __construct(
			public mixed $challenge,
			public string $userAgent = '',
		) {
		}
		public function getParam(string $key): mixed {
			return $this->challenge;
		}
		public function getHeader(string $key): string {
			return $key === 'User-Agent' ? $this->userAgent : '';
		}
	}
	function check(bool $condition, string $label): void {
		if (!$condition) {
			throw new \RuntimeException($label);
		}
	}
	$passed = 0;
	function runCase(string $label, callable $test): void {
		global $passed;
		$test();
		$passed++;
	}
	function fixture(): array {
		$c = new Config();
		$s = new Session();
		$settings = new \OCA\NcBitwarden\Service\UserSettingsService();
		$p = new \OCA\NcBitwarden\Service\VaultwardenProxyService();
		return [new \OCA\NcBitwarden\Service\ZentralUnlockContextService($c, $s, $settings, $p), $c, $s, $settings, $p];
	}
	function rejects(callable $test, string $code, int $status): void {
		try {
			$test();
		} catch (\RuntimeException $e) {
			check($e->getMessage() === $code && $e->getCode() === $status, 'Wrong safe failure');
			return;
		}
		throw new \RuntimeException('Expected denial');
	}
	$nonce = rtrim(strtr(base64_encode(str_repeat("\x01", 32)), '+/', '-_'), '=');
	runCase('regular feature rollout accepts an own current SSO profile without a new IAM group', function () use ($nonce) {
		[$s,$c,$session,$settings,$proxy] = fixture();
		$c->release = 'yes';
		$c->flag = 'no';
		$c->users = '[]';
		check($s->getContext('nc-staff', $nonce)['nextcloudUserId'] === 'nc-staff', 'Own authenticated identity retained');
		check($proxy->calls === 1 && $settings->reads === 1, 'Same own profile path');
		check(!\OCA\NcBitwarden\Service\ZentralUnlockContextService::isPilotUserEnabled($c, 'nc-staff'), 'Release does not widen old prototype list');
	});
	foreach (['bw_sso_nextcloud_user_id', 'bw_access_token', 'bw_sso_login_id', 'bw_provider_fingerprint'] as $missing) {
		runCase('release gate does not allow missing SSO or initialize unknown settings', function () use ($nonce, $missing) {
			[$s,$c,$session,$settings,$proxy] = fixture();
			$c->release = 'yes';
			unset($session->values[$missing]);
			rejects(fn () => $s->getContext('nc-staff', $nonce), 'SESSION_LOCKED', 401);
			check($settings->reads === 0 && $proxy->calls === 0, 'No configuration or provider access');
		});
	}
	runCase('regular feature never accepts a different session owner', function () use ($nonce) {
		[$s,$c,,, $proxy] = fixture();
		$c->release = 'yes';
		rejects(fn () => $s->getContext('nc-other', $nonce), 'SESSION_LOCKED', 401);
		check($proxy->calls === 0, 'No foreign profile');
	});
	runCase('verified current profile only', function () use ($nonce) {
		[$service, , , , $proxy] = fixture();
		$r = $service->getContext('nc-staff', $nonce);
		check(array_keys($r) === ['version','enabled','challenge','issuedAt','expiresAt','nextcloudUserId','vaultUserId','email','providerUrl','keyRevision'], 'Unexpected context fields');
		check($r['version'] === 1 && $r['enabled'] === true && $r['challenge'] === $nonce, 'Protocol');
		check($r['vaultUserId'] === 'a0000000-0000-4000-8000-000000000001' && $r['email'] === 'staff@example.test', 'Server identity');
		check($r['expiresAt'] - $r['issuedAt'] === 30 && abs(time() - $r['issuedAt']) < 2, 'Fresh context');
		check($r['keyRevision'] === hash('sha256', $proxy->profile['key']) && $proxy->calls === 1, 'Live profile required');
		check(!str_contains(json_encode($r), 'synthetic-provider-token') && !str_contains(json_encode($r), '2.AA=='), 'No tokens or keys in context');
	});
	runCase('default off denies without provider call', function () use ($nonce) {
		[$s,$c,,, $p] = fixture();
		$c->flag = 'no';
		rejects(fn () => $s->getContext('nc-staff', $nonce), 'FEATURE_DISABLED', 403);
		check($p->calls === 0, 'No side effect');
	});
	foreach (['[]', '', 'null', '{}', '{"0":"nc-staff"}', '["nc-staff",true]', '["nc-staff",""]', '["NC-STAFF"]', '["*"]', '["nc-different"]'] as $users) {
		runCase('pilot scope fails closed', function () use ($nonce, $users) {
			[$s,$c,,, $p] = fixture();
			$c->users = $users;
			rejects(fn () => $s->getContext('nc-staff', $nonce), 'FEATURE_DISABLED', 403);
			check($p->calls === 0, 'No provider call outside explicit pilot');
		});
	}
	$pilotAgent = 'Mozilla/5.0 MissionLebenPortal/0.25.3-warden-prototype MissionLebenMode/personal';
	$releaseAgent = 'MissionLebenPortal/0.26.0 MissionLebenBuild/111 MissionLebenMode/personal MissionLebenEnrollment/personal-employee MissionLebenWardenRelay/1 MissionLebenWardenNative/1 MissionLebenWardenResume/1';
	foreach (['no', 'yes'] as $enabled) {
		runCase('current regular app requires explicit release rollout while preserving browser and pilot selection', function () use ($nonce, $releaseAgent, $enabled) {
			$c = new Config();
			$c->release = $enabled;
			$c->users = '[]';
			\OCP\Util::$scripts = \OCP\Util::$styles = [];
			$response = (new \OCA\NcBitwarden\Controller\PageController(new Request($nonce, $releaseAgent), $c, 'nc-other'))->index();
			check($response->template === ($enabled === 'yes' ? 'main' : 'native-update'), 'Regular entry feature gate');
			check(count(\OCP\Util::$scripts) === ($enabled === 'yes' ? 1 : 0), 'No fallback login while disabled');
		});
	}
	foreach ([
		['nc-staff', 'yes', $pilotAgent, true],
		['nc-staff', 'no', $pilotAgent, 'unavailable'],
		['nc-unlisted', 'yes', $pilotAgent, 'unavailable'],
		[null, 'yes', $pilotAgent, 'unavailable'],
		['nc-staff', 'yes', 'Mozilla/5.0 Chrome/130.0', false],
		['nc-staff', 'yes', 'MissionLebenPortal/0.25.3 MissionLebenMode/personal', 'update'],
		['nc-staff', 'yes', 'MissionLebenPortal/0.25.3-warden-prototype MissionLebenMode/shared', 'unsupported'],
	] as [$user,$flag,$agent,$pilot]) {
		runCase('pilot assets retain scope with a separate normal settings entry', function () use ($nonce, $user, $flag, $agent, $pilot) {
			$c = new Config();
			$c->flag = $flag;
			\OCP\Util::$scripts = \OCP\Util::$styles = [];
			$controller = new \OCA\NcBitwarden\Controller\PageController(new Request($nonce, $agent), $c, $user);
			$response = $controller->index();
			if (is_string($pilot)) {
				check($response->template === 'native-update' && $response->params['reason'] === $pilot, 'Wrong native notice');
				check($response->headers['Cache-Control'] === 'no-store', 'No cached update gate');
				check(\OCP\Util::$scripts === [] && \OCP\Util::$styles === [\OCA\NcBitwarden\AppInfo\AppConstants::NATIVE_UPDATE_ENTRY], 'Native notice must not start vault/login JS');
				check($response->params['downloadUrl'] === null, 'No premature download');
				return;
			}
			$expected = $pilot ? \OCA\NcBitwarden\AppInfo\AppConstants::NATIVE_ENTRY : \OCA\NcBitwarden\AppInfo\AppConstants::WEB_ENTRY;
			check(count(\OCP\Util::$scripts) === 1
				&& \OCP\Util::$scripts[0] === $expected
				&& \OCP\Util::$styles === \OCP\Util::$scripts, 'Wrong immutable entry selection');
		});
	}
	foreach ([null, [], '', str_repeat('A', 42), str_repeat('A', 44), str_repeat('A', 42) . 'B', $nonce . '='] as $bad) {
		runCase('nonce malformed or noncanonical', function () use ($bad) {
			[$s] = fixture();
			rejects(fn () => $s->getContext('nc-staff', $bad), 'INVALID_REQUEST', 400);
		});
	}
	runCase('missing NC session', function () use ($nonce) {
		[$s] = fixture();
		rejects(fn () => $s->getContext('', $nonce), 'SESSION_LOCKED', 401);
	});
	foreach (['bw_sso_login_id','bw_sso_provider_fingerprint','bw_sso_nextcloud_user_id','bw_access_token','bw_provider_fingerprint'] as $key) {
		runCase('missing current SSO proof', function () use ($nonce, $key) {
			[$s,, $session,, $proxy] = fixture();
			unset($session->values[$key]);
			rejects(fn () => $s->getContext('nc-staff', $nonce), 'SESSION_LOCKED', 401);
			check($proxy->calls === 0, 'Deny before HTTP');
		});
	}
	runCase('Nextcloud account changed without a new Warden SSO', function () use ($nonce) {
		[$s,,,, $p] = fixture();
		rejects(fn () => $s->getContext('nc-other', $nonce), 'SESSION_LOCKED', 401);
		check($p->calls === 0, 'Wrong NC user must not reach provider');
	});
	runCase('provider switched', function () use ($nonce) {
		[$s,,, $settings] = fixture();
		$settings->settings['custom_url'] = 'https://other.example.test';
		rejects(fn () => $s->getContext('nc-staff', $nonce), 'SESSION_LOCKED', 401);
	});
	runCase('classic mode rejected', function () use ($nonce) {
		[$s,,, $settings] = fixture();
		$settings->settings['sso_enabled'] = false;
		rejects(fn () => $s->getContext('nc-staff', $nonce), 'ACCOUNT_MISMATCH', 403);
	});
	foreach (['id' => 'not-a-uuid', 'email' => '', 'key' => '', 'privateKey' => null, '_status' => 1] as $field => $value) {
		runCase('incomplete or uninitialized account', function () use ($nonce, $field, $value) {
			[$s,,,, $p] = fixture();
			$p->profile[$field] = $value;
			rejects(fn () => $s->getContext('nc-staff', $nonce), 'CONTEXT_UNAVAILABLE', 503);
		});
	}
	runCase('SSO switched during profile request', function () use ($nonce) {
		[$s,, $session,, $p] = fixture();
		$p->callback = function () use ($session) {
			$session->values['bw_sso_login_id'] = str_repeat('b', 64);
		};
		rejects(fn () => $s->getContext('nc-staff', $nonce), 'ACCOUNT_MISMATCH', 403);
	});
	foreach ([401,500] as $status) {
		runCase('upstream detail redacted', function () use ($nonce, $status) {
			[$s,,,, $p] = fixture();
			$p->callback = function () use ($status) {
				throw new \RuntimeException('secret-upstream-body', $status);
			};
			rejects(fn () => $s->getContext('nc-staff', $nonce), $status === 401?'SESSION_LOCKED':'CONTEXT_UNAVAILABLE', $status === 401?401:503);
		});
	}
	runCase('key rotation changes revision', function () use ($nonce) {
		[$s,,,, $p] = fixture();
		$before = $s->getContext('nc-staff', $nonce);
		$p->profile['key'] = '2.Bw==|CA==|CQ==';
		check($before['keyRevision'] !== $s->getContext('nc-staff', $nonce)['keyRevision'], 'Revision binding');
	});
	runCase('controller success and failures never cache', function () use ($nonce) {
		[$s,$c] = fixture();
		$controller = new \OCA\NcBitwarden\Controller\ZentralUnlockController('nc_bitwarden', new Request($nonce), $s, 'nc-staff');
		foreach (['yes','no'] as $flag) {
			$c->flag = $flag;
			$r = $controller->context();
			check($r->headers['Cache-Control'] === 'no-store' && $r->headers['Pragma'] === 'no-cache', 'No cache');
			check($r->status === ($flag === 'yes'?200:403), 'Status');
		}
	});
	foreach (['http://vault.example.test','https://user@vault.example.test','https://vault.example.test/?x=y','https://vault.example.test/#x','https://vault.example.test/../other'] as $url) {
		runCase('unsafe provider rejected', fn () => rejects(fn () => \OCA\NcBitwarden\Service\ZentralUnlockContextService::canonicalProvider($url), 'ACCOUNT_MISMATCH', 403));
	}
	echo "Zentral context: {$passed} security cases passed.\n";
}
