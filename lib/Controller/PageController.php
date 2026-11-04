<?php

namespace OCA\NcBitwarden\Controller;

use OCA\NcBitwarden\AppInfo\AppConstants;
use OCA\NcBitwarden\Service\ZentralUnlockContextService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\IConfig;
use OCP\IRequest;
use OCP\Util;

final class PageController extends Controller {
	public function __construct(
		IRequest $request,
		private IConfig $config,
		private ?string $userId,
	) {
		parent::__construct(AppConstants::APP_ID, $request);
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function index(): TemplateResponse {
		$entry = 'nc_bitwarden-web-3ce11fa5f533';
		$userAgent = $this->request->getHeader('User-Agent');
		// The UA selects assets only; the context API independently checks scope.
		if (ZentralUnlockContextService::isUserEnabled($this->config, $this->userId ?? '')
			&& preg_match('~(?:^|\s)MissionLebenPortal/[0-9]+\.[0-9]+\.[0-9]+-warden-prototype(?:\s|$)~', $userAgent)
			&& preg_match('~(?:^|\s)MissionLebenMode/personal(?:\s|$)~', $userAgent)) {
			$entry = 'nc_bitwarden-zentral-pilot-3ce11fa5f533';
		}
		Util::addScript(AppConstants::APP_ID, $entry);
		Util::addStyle(AppConstants::APP_ID, $entry);
		return new TemplateResponse(AppConstants::APP_ID, 'main');
	}
}
