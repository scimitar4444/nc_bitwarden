<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\AppInfo;

/**
 * Statische Anwendungsmetadaten ohne Nextcloud-Bootstrap-Logik.
 */
final class AppConstants {
	public const APP_ID = 'nc_bitwarden';
	public const WEB_ENTRY = 'nc_bitwarden-web-2.8.0-ba1e8f70f0da';
	public const NATIVE_ENTRY = 'nc_bitwarden-native-2.8.0-ba1e8f70f0da';
	public const SETTINGS_ENTRY = 'nc_bitwarden-settings-2.8.0-ba1e8f70f0da';
	public const ADMIN_ENTRY = 'nc_bitwarden-admin-settings-2.8.0-ba1e8f70f0da';
	public const NATIVE_UPDATE_ENTRY = 'nc_bitwarden-native-update-2.8.0-ba1e8f70f0da';

	private function __construct() {
	}
}
