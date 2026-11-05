<?php

namespace OCA\NcBitwarden\Controller;

use OCA\NcBitwarden\AppInfo\AppConstants;
use OCA\NcBitwarden\Service\ZentralNativeClient;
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
		$entry = AppConstants::WEB_ENTRY;
		$userAgent = $this->request->getHeader('User-Agent');
		// Markers select presentation, never account rights or native key access.
		if (ZentralNativeClient::isApp($userAgent)) {
			$reason = ZentralNativeClient::notice($userAgent);
			$enabled = ZentralNativeClient::isPilot($userAgent)
				? ZentralUnlockContextService::isPilotUserEnabled($this->config, $this->userId ?? '')
				: ZentralUnlockContextService::isReleaseEnabled($this->config) && ($this->userId ?? '') !== '';
			if ($reason !== null || !$enabled) {
				Util::addStyle(AppConstants::APP_ID, AppConstants::NATIVE_UPDATE_ENTRY);
				$response = new TemplateResponse(AppConstants::APP_ID, 'native-update', [
					'reason' => $reason ?? 'unavailable',
					'minimumVersion' => ZentralNativeClient::MIN_VERSION,
					'downloadUrl' => $reason === 'update' ? ZentralNativeClient::downloadUrl($this->config) : null,
				]);
				$response->addHeader('Cache-Control', 'no-store');
				$response->addHeader('Pragma', 'no-cache');
				return $response;
			}
			$entry = ZentralNativeClient::supportsPersonalVault($userAgent)
				? AppConstants::PERSONAL_NATIVE_ENTRY : AppConstants::NATIVE_ENTRY;
		}
		Util::addScript(AppConstants::APP_ID, $entry);
		Util::addStyle(AppConstants::APP_ID, $entry);
		$response = new TemplateResponse(AppConstants::APP_ID, 'main');
		$response->addHeader('Cache-Control', 'no-store');
		$response->addHeader('Vary', 'Cookie, User-Agent');
		return $response;
	}
}
