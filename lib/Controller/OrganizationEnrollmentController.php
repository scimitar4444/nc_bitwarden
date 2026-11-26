<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\Controller;

use OCA\NcBitwarden\Service\OrganizationEnrollmentClient;
use OCA\NcBitwarden\Service\VaultwardenProxyService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\JSONResponse;
use OCP\IRequest;

final class OrganizationEnrollmentController extends Controller {

	public function __construct(
		string $appName,
		IRequest $request,
		private VaultwardenProxyService $proxyService,
		private OrganizationEnrollmentClient $client,
		private string $userId,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	public function ensure(): JSONResponse {
		return $this->execute('ensure');
	}

	#[NoAdminRequired]
	public function queue(): JSONResponse {
		return $this->execute('queue');
	}

	#[NoAdminRequired]
	public function confirm(): JSONResponse {
		$this->request->throwDecodingExceptionIfAny();
		$confirmations = $this->request->getParam('confirmations', []);
		if (!is_array($confirmations) || count($confirmations) > 10) {
			return new JSONResponse(['error' => 'INVALID_CONFIRMATION_BATCH'], 400);
		}
		return $this->execute('confirm', $confirmations);
	}

	private function execute(string $operation, array $confirmations = []): JSONResponse {
		try {
			$response = new JSONResponse($this->proxyService->organizationEnrollment(
				$this->userId, $this->client, $operation, $confirmations,
			));
		} catch (\Throwable $exception) {
			$code = (int)$exception->getCode();
			$status = $code >= 400 && $code <= 599 ? $code : 503;
			$message = preg_match('/^[A-Z_]{1,80}$/D', $exception->getMessage())
				? $exception->getMessage() : 'ENROLLMENT_UNAVAILABLE';
			/** @psalm-suppress InvalidArgument */
			$response = new JSONResponse(['error' => $message], $status);
		}
		$response->addHeader('Cache-Control', 'no-store');
		return $response;
	}
}
