<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\Service;

use OCP\IConfig;

/** UI/protocol selection only. These markers never authorize an account. */
final class ZentralNativeClient {
	public const MIN_VERSION = '0.26.0';
	public const MIN_BUILD = 111;
	public const DOWNLOAD_URL = 'https://github.com/scimitar4444/mission-leben-portal-android/releases/download/v0.26.0/mission-leben-zentral.apk';

	public static function isApp(string $agent): bool {
		return str_contains($agent, 'MissionLebenPortal/');
	}

	public static function isPilot(string $agent): bool {
		return self::token($agent, 'MissionLebenPortal/') === '0.25.3-warden-prototype'
			&& self::token($agent, 'MissionLebenMode/') === 'personal';
	}

	public static function supportsRelease(string $agent): bool {
		$version = self::token($agent, 'MissionLebenPortal/');
		$build = self::token($agent, 'MissionLebenBuild/');
		return $version !== null && $build !== null
			&& preg_match('/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/D', $version) === 1
			&& version_compare($version, self::MIN_VERSION, '>=')
			&& preg_match('/^[1-9][0-9]{0,8}$/D', $build) === 1
			&& (int)$build >= self::MIN_BUILD
			&& self::token($agent, 'MissionLebenMode/') === 'personal'
			&& self::token($agent, 'MissionLebenEnrollment/') === 'personal-employee'
			&& self::token($agent, 'MissionLebenWardenRelay/') === '1'
			&& self::token($agent, 'MissionLebenWardenNative/') === '1'
			&& self::token($agent, 'MissionLebenWardenResume/') === '1';
	}

	public static function notice(string $agent): ?string {
		if (!self::isApp($agent)) {
			return null;
		}
		if (self::requestsPersonalVault($agent) && !self::supportsPersonalVault($agent)) {
			return 'unsupported';
		}
		if (self::isPilot($agent) || self::supportsRelease($agent)) {
			return null;
		}
		$version = self::token($agent, 'MissionLebenPortal/');
		$build = self::token($agent, 'MissionLebenBuild/');
		if ($version !== null && preg_match('/^[0-9]+\.[0-9]+\.[0-9]+$/D', $version) === 1
			&& (version_compare($version, self::MIN_VERSION, '<')
				|| ($build !== null && preg_match('/^[1-9][0-9]{0,8}$/D', $build) === 1 && (int)$build < self::MIN_BUILD))) {
			return 'update';
		}
		if ($version !== null && version_compare($version, self::MIN_VERSION, '>=')
			&& (self::token($agent, 'MissionLebenEnrollment/') !== 'personal-employee'
				|| self::token($agent, 'MissionLebenMode/') !== 'personal')) {
			return 'profile';
		}
		return 'unsupported';
	}

	public static function requestsPersonalVault(string $agent): bool {
		return str_contains($agent, 'MissionLebenWardenPersonal/');
	}

	public static function supportsPersonalVault(string $agent): bool {
		return self::supportsRelease($agent)
			&& self::token($agent, 'MissionLebenWardenPersonal/') === '1';
	}

	public static function supportsRelay(string $agent): bool {
		return self::supportsRelease($agent)
			|| (self::isPilot($agent) && self::token($agent, 'MissionLebenWardenRelay/') === '1');
	}

	public static function downloadUrl(IConfig $config): ?string {
		// Enabled by deployment only after the fixed public APK/manifest is verified.
		return $config->getAppValue('nc_bitwarden', 'zentral_update_download_enabled', 'no') === 'yes'
			&& $config->getAppValue('nc_bitwarden', 'zentral_update_download_url', '') === self::DOWNLOAD_URL
			? self::DOWNLOAD_URL : null;
	}

	private static function token(string $agent, string $prefix): ?string {
		if (strlen($agent) > 4096) {
			return null;
		}
		$matches = array_values(array_filter(
			preg_split('/\s+/', trim($agent)) ?: [],
			static fn (string $token): bool => str_starts_with($token, $prefix),
		));
		return count($matches) === 1 ? substr($matches[0], strlen($prefix)) : null;
	}
}
