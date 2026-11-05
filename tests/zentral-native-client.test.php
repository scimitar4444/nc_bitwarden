<?php

declare(strict_types=1);

namespace OCP {
	interface IConfig {}
	interface IRequest {}
	class Util {
		public static array $scripts = [];
		public static function addScript(string $app, string $entry): void { self::$scripts[] = $entry; }
		public static function addStyle(string $app, string $entry): void {}
	}
}
namespace OCP\AppFramework {
	class Controller { public function __construct(string $app, protected \OCP\IRequest $request) {} }
}
namespace OCP\AppFramework\Http {
	class TemplateResponse {
		public function __construct(string $app, public string $template, public array $params = []) {}
		public function addHeader(string $name, string $value): void {}
	}
}
namespace OCA\NcBitwarden\Service {
	class ZentralUnlockContextService {
		public static function isReleaseEnabled(\OCP\IConfig $config): bool { return $config->getAppValue('nc_bitwarden', 'zentral_unlock_enabled', 'no') === 'yes'; }
		public static function isPilotUserEnabled(\OCP\IConfig $config, string $user): bool { return false; }
	}
}

namespace {
	use OCA\NcBitwarden\Service\ZentralNativeClient as Client;

	require __DIR__ . '/../lib/Service/ZentralNativeClient.php';
	final class NativeConfig implements \OCP\IConfig {
		public array $values = [];
		public function getAppValue(string $app, string $key, string $default): string {
			return $this->values[$key] ?? $default;
		}
	}
	$passed = 0;
	function verify(bool $ok, string $name): void {
		global $passed;
		if (!$ok) {
			throw new \RuntimeException($name);
		}
		$passed++;
	}
	$release = 'Mozilla/5.0 MissionLebenPortal/0.26.0 MissionLebenBuild/111 MissionLebenMode/personal MissionLebenEnrollment/personal-employee MissionLebenWardenRelay/1 MissionLebenWardenNative/1 MissionLebenWardenResume/1';
	$pilot = 'Mozilla/5.0 MissionLebenPortal/0.25.3-warden-prototype MissionLebenMode/personal MissionLebenWardenRelay/1 MissionLebenWardenResume/1';
	verify(Client::supportsRelease($release) && Client::notice($release) === null, 'Regular supported client');
	verify(Client::supportsRelease(str_replace(['0.26.0', '/111'], ['0.27.0', '/112'], $release)), 'Future compatible version');
	verify(!Client::supportsRelease($pilot) && Client::isPilot($pilot) && Client::supportsRelay($pilot), 'Old explicit pilot is a separate protocol class');
	verify(!Client::isApp('Mozilla/5.0 Chrome/150') && Client::notice('Mozilla/5.0 Chrome/150') === null, 'Ordinary browser unchanged');
	$personal = str_replace(['0.26.0', '/111'], ['0.27.0', '/112'], $release) . ' MissionLebenWardenPersonal/1';
	verify(!Client::supportsPersonalVault($release) && Client::supportsPersonalVault($personal), 'Only new explicit regular feature marker selects personal-only product mode');
	foreach ([$personal . ' MissionLebenWardenPersonal/1', str_replace('WardenPersonal/1', 'WardenPersonal/2', $personal), $pilot . ' MissionLebenWardenPersonal/1'] as $invalid) {
		verify(!Client::supportsPersonalVault($invalid) && Client::notice($invalid) === 'unsupported', 'Invalid personal capability cannot fall back to broad native view');
	}
	foreach (['MissionLebenPortal/0.25.3 MissionLebenMode/personal', str_replace('/111', '/110', $release), str_replace('0.26.0', '0.25.9', $release)] as $agent) {
		verify(!Client::supportsRelease($agent) && Client::notice($agent) === 'update', 'Old app needs an update');
	}
	foreach (['shared-account-handset', 'facility-tablet', 'unknown'] as $profile) {
		$agent = str_replace('Enrollment/personal-employee', 'Enrollment/' . $profile, $release);
		verify(!Client::supportsRelease($agent) && Client::notice($agent) === 'profile', 'Current non-employee registration must not loop through an update');
	}
	foreach (['MissionLebenWardenRelay/', 'MissionLebenWardenNative/', 'MissionLebenWardenResume/'] as $prefix) {
		foreach ([str_replace(' ' . $prefix . '1', '', $release), str_replace($prefix . '1', $prefix . '2', $release), $release . ' ' . $prefix . '1'] as $agent) {
			verify(!Client::supportsRelease($agent) && Client::notice($agent) === 'unsupported', 'Missing, unknown or duplicate capability fails closed');
		}
	}
	foreach ([$release . ' MissionLebenPortal/0.26.0', $release . ' MissionLebenBuild/111', str_replace('/111', '/0111', $release), str_repeat('x', 4100) . ' ' . $release] as $agent) {
		verify(!Client::supportsRelease($agent), 'Malformed or ambiguous client marker');
	}
	$config = new NativeConfig();
	verify(Client::downloadUrl($config) === null, 'No premature download link');
	$config->values = ['zentral_update_download_enabled' => 'yes', 'zentral_update_download_url' => 'https://example.test/update.apk'];
	verify(Client::downloadUrl($config) === null, 'Arbitrary or old APK cannot be configured as update');
	$config->values['zentral_update_download_url'] = Client::DOWNLOAD_URL;
	verify(Client::downloadUrl($config) === Client::DOWNLOAD_URL, 'Verified fixed release link can be activated');

	require __DIR__ . '/../l10n/de.php';
	$l = new class($TRANSLATIONS) {
		public function __construct(private array $translations) {
		}
		public function t(string $text, array $args = []): string {
			return vsprintf($this->translations[$text] ?? $text, $args);
		}
	};
	function p(string $value): void {
		echo htmlspecialchars($value, ENT_QUOTES, 'UTF-8');
	}
	foreach (['update', 'profile', 'unsupported', 'unavailable'] as $reason) {
		$_ = ['reason' => $reason, 'minimumVersion' => Client::MIN_VERSION, 'downloadUrl' => null];
		ob_start();
		require __DIR__ . '/../templates/native-update.php';
		$html = ob_get_clean();
		verify(!str_contains($html, '<script') && !str_contains($html, 'pw.mission-leben.de') && !str_contains($html, 'type="password"'), 'Notice never boots login or exposes private provider');
		verify(!str_contains($html, 'href='), 'Unpublished update has no download link');
		verify(str_contains($html, $reason === 'update' ? 'Aktualisiere Zentral' : ($reason === 'profile' ? 'Mitarbeiterhandy' : ($reason === 'unsupported' ? 'Android-WebView' : 'noch nicht freigegeben'))), 'German server-rendered notice');
	}
	$_ = ['reason' => 'update', 'minimumVersion' => Client::MIN_VERSION, 'downloadUrl' => Client::downloadUrl($config)];
	ob_start();
	require __DIR__ . '/../templates/native-update.php';
	$html = ob_get_clean();
	verify(str_contains($html, 'Update herunterladen') && str_contains($html, Client::DOWNLOAD_URL) && !str_contains($html, 'target="_blank"'), 'Old app gets a direct browser-compatible anchor after release activation');

	require __DIR__ . '/../lib/AppInfo/AppConstants.php';
	require __DIR__ . '/../lib/Controller/PageController.php';
	$config->values['zentral_unlock_enabled'] = 'yes';
	foreach (['Chrome/150' => \OCA\NcBitwarden\AppInfo\AppConstants::WEB_ENTRY,
		$release => \OCA\NcBitwarden\AppInfo\AppConstants::NATIVE_ENTRY,
		$personal => \OCA\NcBitwarden\AppInfo\AppConstants::PERSONAL_NATIVE_ENTRY,
		$personal . ' MissionLebenWardenPersonal/1' => null] as $agent => $entry) {
		\OCP\Util::$scripts = [];
		$request = new class($agent) implements \OCP\IRequest {
			public function __construct(private string $agent) {}
			public function getHeader(string $name): string { return $name === 'User-Agent' ? $this->agent : ''; }
		};
		$page = new \OCA\NcBitwarden\Controller\PageController($request, $config, 'synthetic-user');
		$response = $page->index();
		verify(\OCP\Util::$scripts === ($entry === null ? [] : [$entry])
			&& $response->template === ($entry === null ? 'native-update' : 'main'), 'Server selects browser, existing native and new personal entry independently');
	}
	echo "Zentral native client: $passed cases passed.\n";
}
