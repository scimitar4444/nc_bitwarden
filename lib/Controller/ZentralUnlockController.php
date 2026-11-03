<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\Controller;

use OCA\NcBitwarden\Service\ZentralUnlockContextService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\JSONResponse;
use OCP\IRequest;

final class ZentralUnlockController extends Controller {
	public function __construct(
		string $appName,
		IRequest $request,
		private ZentralUnlockContextService $contextService,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function context(): JSONResponse {
		try {
			$response = new JSONResponse($this->contextService->getContext(
				$this->userId ?? '', $this->request->getParam('challenge'),
			));
		} catch (\Throwable $error) {
			$status = in_array($error->getCode(), [400, 401, 403, 503], true)
				? $error->getCode() : 503;
			$code = in_array($error->getMessage(), [
				'INVALID_REQUEST', 'SESSION_LOCKED', 'FEATURE_DISABLED',
				'ACCOUNT_MISMATCH', 'CONTEXT_UNAVAILABLE',
			], true) ? $error->getMessage() : 'CONTEXT_UNAVAILABLE';
			$response = new JSONResponse([
				'version' => 1, 'error' => ['code' => $code],
			], $status);
		}
		$response->addHeader('Cache-Control', 'no-store');
		$response->addHeader('Pragma', 'no-cache');
		$response->addHeader('X-Content-Type-Options', 'nosniff');
		return $response;
	}
}
