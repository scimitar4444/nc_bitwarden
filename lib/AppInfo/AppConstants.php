<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\AppInfo;

/**
 * Statische Anwendungsmetadaten ohne Nextcloud-Bootstrap-Logik.
 */
final class AppConstants {
	public const APP_ID = 'nc_bitwarden';
	public const WEB_ENTRY = 'nc_bitwarden-web-2.8.0-b0bd80509fc9';
	public const NATIVE_ENTRY = 'nc_bitwarden-native-2.8.0-b0bd80509fc9';
	public const PERSONAL_NATIVE_ENTRY = 'nc_bitwarden-personal-native-2.8.0-b0bd80509fc9';
	public const SETTINGS_ENTRY = 'nc_bitwarden-settings-2.8.0-b0bd80509fc9';
	public const ADMIN_ENTRY = 'nc_bitwarden-admin-settings-2.8.0-b0bd80509fc9';
	public const NATIVE_UPDATE_ENTRY = 'nc_bitwarden-native-update-2.8.0-b0bd80509fc9';

	private function __construct() {
	}
}
