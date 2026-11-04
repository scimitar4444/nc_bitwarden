<?php

namespace OCA\NcBitwarden\Settings;

use OCA\NcBitwarden\AppInfo\AppConstants;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\Settings\ISettings;
use OCP\Util;

final class Admin implements ISettings {
	public function getForm(): TemplateResponse {
		Util::addScript(
			AppConstants::APP_ID,
			AppConstants::ADMIN_ENTRY,
		);
		Util::addStyle(
			AppConstants::APP_ID,
			AppConstants::ADMIN_ENTRY,
		);

		return new TemplateResponse(
			AppConstants::APP_ID,
			'admin-settings',
		);
	}

	public function getSection(): string {
		return AppConstants::APP_ID;
	}

	public function getPriority(): int {
		return 10;
	}
}
