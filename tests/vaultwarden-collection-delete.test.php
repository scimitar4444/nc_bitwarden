<?php

declare(strict_types=1);

namespace OCP {
	interface IRequest {
	}
	interface IConfig {
	}
	interface ISession {
	}
}

namespace OCP\Http\Client {
	interface IClientService {
	}
}

namespace Psr\Log {
	interface LoggerInterface {
	}
}

namespace OCP\AppFramework {
	class Controller {
		public function __construct(
			string $appName,
			protected \OCP\IRequest $request,
		) {
		}
	}
}

namespace OCP\AppFramework\Http {
	final class JSONResponse {
		public array $headers = [];
		public bool $throttled = false;
		public function __construct(
			public array $data = [],
			public int $status = 200,
		) {
		}
		public function getStatus(): int {
			return $this->status;
		}
		public function addHeader(string $key, string $value): void {
			$this->headers[$key] = $value;
		}
		public function throttle(): void {
			$this->throttled = true;
		}
	}
}

namespace OCA\NcBitwarden\Service {
	final class SsoService {
	}
	final class UserSettingsService {
		public function getSettings(string $userId): array {
			return ['classic_login_allowed' => false];
		}
		public function getApiUrls(string $userId): array {
			return ['identity' => 'https://vault.example.test/identity', 'api' => 'https://vault.example.test/api'];
		}
	}
}

namespace {
	use OCA\NcBitwarden\Controller\VaultwardenApiController;
	use OCA\NcBitwarden\Service\VaultwardenProxyService;

	require __DIR__ . '/../lib/Service/VaultwardenProxyService.php';
	require __DIR__ . '/../lib/Controller/VaultwardenApiController.php';

	final class CollectionTestResponse {
		public function __construct(
			private int $status = 200,
			private string $body = '',
		) {
		}
		public function getStatusCode(): int {
			return $this->status;
		}
		public function getBody(): string {
			return $this->body;
		}
	}
	final class CollectionTestException extends \RuntimeException {
		public function __construct(
			private CollectionTestResponse $response,
		) {
			parent::__construct('Opaque upstream failure');
		}
		public function getResponse(): CollectionTestResponse {
			return $this->response;
		}
	}
	final class CollectionTestClient implements \OCP\Http\Client\IClientService {
		public array $requests = [];
		public int $status = 200;
		public string $errorBody = '';
		public array $successBodies = [];
		public function newClient(): self {
			return $this;
		}
		public function delete(string $url, array $options): CollectionTestResponse {
			return $this->send('DELETE', $url, $options);
		}
		public function post(string $url, array $options): CollectionTestResponse {
			return $this->send('POST', $url, $options);
		}
		public function put(string $url, array $options): CollectionTestResponse {
			return $this->send('PUT', $url, $options);
		}
		public function get(string $url, array $options): CollectionTestResponse {
			return $this->send('GET', $url, $options);
		}
		private function send(string $method, string $url, array $options): CollectionTestResponse {
			$this->requests[] = [$method, $url, $options];
			if ($this->status >= 400) {
				throw new CollectionTestException(new CollectionTestResponse($this->status, $this->errorBody));
			}
			return new CollectionTestResponse(200, $this->successBodies[$url] ?? '');
		}
	}
	final class CollectionTestSession implements \OCP\ISession {
		public array $values;
		public function __construct() {
			$this->values = ['bw_access_token' => 'synthetic-token', 'bw_token_expiry' => time() + 3600,
				'bw_provider_fingerprint' => hash('sha256', "https://vault.example.test/identity\nhttps://vault.example.test/api")];
		}
		public function get(string $key): mixed {
			return $this->values[$key] ?? null;
		}
		public function remove(string $key): void {
			unset($this->values[$key]);
		}
	}
	function collectionFixture(array $body = []): array {
		$client = new CollectionTestClient();
		$session = new CollectionTestSession();
		$proxy = new VaultwardenProxyService($client, $session, new \OCA\NcBitwarden\Service\UserSettingsService());
		$request = new class($body) implements \OCP\IRequest {
			public function __construct(
				private array $body,
			) {
			}
			public function getParams(): array {
				// Nextcloud includes its internal route name in getParams().
				return ['_route' => 'nc_bitwarden.vaultwarden_api.synthetic'] + $this->body;
			}
			public function throwDecodingExceptionIfAny(): void {
			}
			public function getParam(string $key, mixed $default): mixed {
				return $this->body[$key] ?? $default;
			}
		};
		$controller = new VaultwardenApiController('nc_bitwarden', $request,
			$proxy, new \OCA\NcBitwarden\Service\SsoService(), new class implements \OCP\IConfig {},
			new class implements \Psr\Log\LoggerInterface {
				public function error(string $message, array $context): void {
				}
			}, 'synthetic-user');
		return [$controller, $client, $session];
	}
	$passed = 0;
	function checkCollection(bool $condition, string $message): void {
		global $passed;
		if (!$condition) {
			throw new \RuntimeException($message);
		}
		$passed++;
	}
	foreach (['deleteCollectionPost', 'deleteCollectionDelete'] as $method) {
		[$controller, $client] = collectionFixture();
		$response = $controller->$method('synthetic-org', 'synthetic-collection');
		checkCollection($response->status === 200 && $response->data === [], 'Empty success response is accepted');
		checkCollection(count($client->requests) === 1 && $client->requests[0][0] === 'DELETE'
			&& $client->requests[0][1] === 'https://vault.example.test/api/organizations/synthetic-org/collections/synthetic-collection', 'Both local aliases use the supported upstream DELETE endpoint');
		checkCollection($client->requests[0][2]['headers']['Authorization'] === 'Bearer synthetic-token'
			&& !isset($client->requests[0][2]['json']), 'Existing user token forwarded with no payload or privilege fallback');
	}
	[$controller, $client, $session] = collectionFixture();
	unset($session->values['bw_access_token']);
	checkCollection($controller->deleteCollectionPost('synthetic-org', 'synthetic-collection')->status === 401 && $client->requests === [], 'Missing session never reaches the provider');
	[$controller, $client] = collectionFixture();
	$client->status = 403;
	$client->errorBody = '{"message":"Not allowed"}';
	$response = $controller->deleteCollectionPost('synthetic-org', 'synthetic-collection');
	checkCollection($response->status === 403 && $response->data['error'] === 'Not allowed' && count($client->requests) === 1, 'Provider permission denial remains a denial without retries');
	[$controller, $client] = collectionFixture();
	$client->status = 404;
	$client->errorBody = '<!DOCTYPE html><title>Not found</title>';
	$response = $controller->deleteCollectionPost('synthetic-org', 'synthetic-collection');
	checkCollection($response->status === 404 && str_contains($response->data['error'], '404')
		&& !str_contains($response->data['error'], 'Einstellungen') && !str_contains($response->data['error'], '<'), 'A missing resource does not falsely ask to change the configured server URL');
	[$controller, $client] = collectionFixture();
	$controller->deleteFolderPost('synthetic-folder');
	checkCollection($client->requests[0][0] === 'POST' && $client->requests[0][1] === 'https://vault.example.test/api/folders/synthetic-folder/delete', 'Supported personal-folder compatibility endpoint stays unchanged');
	foreach (['updateCollectionPost', 'updateCollectionPut'] as $method) {
		[$controller, $client] = collectionFixture(['name' => 'synthetic-encrypted-name']);
		$controller->$method('synthetic-org', 'synthetic-collection');
		checkCollection($client->requests[0][0] === 'PUT', 'Both rename aliases use upstream PUT');
	}
	[$controller, $client] = collectionFixture(['organizationId' => 'synthetic-org', 'parentId' => 'parent', 'name' => 'encrypted-child']);
	$controller->createSharedSubfolder('synthetic-org');
	checkCollection($client->requests[0][0] === 'POST' && $client->requests[0][1] === 'https://vault.example.test/api/organizations/synthetic-org/warden-folders'
		&& $client->requests[0][2]['json'] === ['parentId' => 'parent', 'name' => 'encrypted-child'], 'Scoped creation forwards only the child payload using the existing user token');
	$renames = [['id' => 'folder', 'name' => 'encrypted-new-name']];
	[$controller, $client] = collectionFixture(['organizationId' => 'synthetic-org', 'renames' => $renames]);
	$controller->renameSharedFolders('synthetic-org');
	checkCollection($client->requests[0][0] === 'PUT' && str_ends_with($client->requests[0][1], '/warden-folders/names')
		&& $client->requests[0][2]['headers']['Authorization'] === 'Bearer synthetic-token', 'Atomic scoped renames use the current user session');
	checkCollection($client->requests[0][2]['json'] === ['renames' => $renames], 'Scoped rename strips Nextcloud route metadata and URL parameters before strict provider validation');
	$client->status = 403;
	$response = $controller->renameSharedFolders('synthetic-org');
	checkCollection($response->status === 403 && count($client->requests) === 2, 'Scoped permission denial has no privileged retry');
	[$controller, $client] = collectionFixture();
	$controller->deleteEmptySharedFolder('synthetic-org', 'synthetic-collection');
	checkCollection($client->requests[0][0] === 'DELETE' && str_ends_with($client->requests[0][1], '/warden-folders/synthetic-collection'), 'Empty-only deletion uses the bounded server operation');
	$client->status = 409;
	checkCollection($controller->deleteEmptySharedFolder('synthetic-org', 'synthetic-collection')->status === 409, 'Server nonempty denial is preserved');
	[$controller, $client] = collectionFixture(['email' => 'other@example.invalid']);
	$client->successBodies = [
		'https://vault.example.test/api/accounts/profile' => '{"id":"own-account","email":"own@example.invalid"}',
		'https://vault.example.test/identity/accounts/prelogin' => '{"kdf":0,"kdfIterations":600000}',
	];
	$response = $controller->ownTwoFactorParameters();
	checkCollection($response->data['accountId'] === 'own-account' && $response->data['email'] === 'own@example.invalid'
		&& $client->requests[1][2]['json'] === ['email' => 'own@example.invalid'], 'Authenticated security parameters use only the actual bearer account email');
	checkCollection($client->requests[0][2]['headers']['Authorization'] === 'Bearer synthetic-token'
		&& $response->headers['Cache-Control'] === 'no-store', 'Own-account security parameters require the existing session and are not cacheable');
	[$controller, $client] = collectionFixture(['accountId' => 'other-account', 'masterPasswordHash' => 'synthetic-hash']);
	$client->successBodies['https://vault.example.test/api/accounts/profile'] = '{"id":"own-account"}';
	checkCollection($controller->beginAuthenticatorSetup()->status === 409 && count($client->requests) === 1
		&& $client->requests[0][0] === 'GET', 'Changed account context never forwards a password verifier');
	[$controller, $client] = collectionFixture(['accountId' => 'own-account', 'masterPasswordHash' => 'synthetic-hash', '_route' => 'internal', 'email' => 'other@example.invalid']);
	$client->successBodies['https://vault.example.test/api/accounts/profile'] = '{"id":"own-account"}';
	$controller->beginAuthenticatorSetup();
	checkCollection($client->requests[1][1] === 'https://vault.example.test/api/two-factor/get-authenticator'
		&& $client->requests[1][2]['json'] === ['masterPasswordHash' => 'synthetic-hash'], 'Authenticator setup forwards only the verifier for the authenticated account');
	[$controller, $client] = collectionFixture(['accountId' => 'own-account', 'key' => 'invalid', 'token' => '123456', 'userVerificationToken' => 'synthetic-verification']);
	$client->successBodies['https://vault.example.test/api/accounts/profile'] = '{"id":"own-account"}';
	$response = $controller->activateAuthenticator();
	checkCollection($response->status === 400 && $response->throttled && count($client->requests) === 1, 'Malformed authenticator activation is throttled before credential forwarding');
	[$controller, $client] = collectionFixture(['accountId' => 'own-account', 'masterPasswordHash' => 'synthetic-hash']);
	$client->successBodies['https://vault.example.test/api/accounts/profile'] = '{"id":"own-account"}';
	$controller->authenticatorRecovery();
	checkCollection($client->requests[1][1] === 'https://vault.example.test/api/two-factor/get-recover'
		&& $client->requests[1][2]['json'] === ['masterPasswordHash' => 'synthetic-hash'], 'Recovery-code retrieval remains a native authenticated protected action');
	echo "Collection operations: $passed regression checks passed.\n";
}
