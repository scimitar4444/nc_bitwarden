<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\Controller;

use OCA\NcBitwarden\Service\ZentralSsoRelayService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\Attribute\UseSession;
use OCP\AppFramework\Http\RedirectResponse;
use OCP\IRequest;

final class SsoRelayController extends Controller {
	public function __construct(
		string $appName,
		IRequest $request,
		private ZentralSsoRelayService $relay,
		private string $userId,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	#[UseSession]
	public function callback(): RedirectResponse {
		$status = 'error';
		try {
			// Only this OAuth callback omits the normal NC requesttoken. Its own
			// one-use state is bound to the authenticated NC session, UID and PKCE flow.
			$type = $this->request->getHeader('Content-Type');
			if (preg_match('~^application/x-www-form-urlencoded(?:\s*;\s*charset=UTF-8)?$~iD', $type) !== 1
				|| str_contains($this->request->getRequestUri(), '?')) {
				throw new \RuntimeException('INVALID_REQUEST', 400);
			}
			$body = file_get_contents('php://input', false, null, 0, 8193);
			if (!is_string($body)) {
				throw new \RuntimeException('INVALID_REQUEST', 400);
			}
			$result = $this->relay->complete($this->userId, $this->request->getHeader('User-Agent'), $body);
			$status = match ($result['status'] ?? '') {
				'complete' => 'complete',
				'two_factor_required' => 'twofactor',
				default => 'error',
			};
		} catch (\Throwable $error) {
			// No raw errors, callback fields, cookies or URL queries in logs/response.
		}
		$response = new RedirectResponse('https://nextcloud.mission-leben.de/apps/nc_bitwarden/?sso=' . $status, 303);
		$response->addHeader('Cache-Control', 'no-store');
		$response->addHeader('Pragma', 'no-cache');
		$response->addHeader('Referrer-Policy', 'no-referrer');
		$response->addHeader('X-Content-Type-Options', 'nosniff');
		return $response;
	}
}
