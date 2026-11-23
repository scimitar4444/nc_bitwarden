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
		public function __construct(string $appName, \OCP\IRequest $request) {
		}
	}
}

namespace OCP\AppFramework\Http {
	final class JSONResponse {
		public function __construct(
			public array $data = [],
			public int $status = 200,
		) {
		}
	}
}

namespace OCA\NcBitwarden\Service {
	final class SsoService {
	}
	final class UserSettingsService {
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
		public function newClient(): self {
			return $this;
		}
		public function delete(string $url, array $options): CollectionTestResponse {
			return $this->send('DELETE', $url, $options);
		}
		public function post(string $url, array $options): CollectionTestResponse {
			return $this->send('POST', $url, $options);
		}
		private function send(string $method, string $url, array $options): CollectionTestResponse {
			$this->requests[] = [$method, $url, $options];
			if ($this->status >= 400) {
				throw new CollectionTestException(new CollectionTestResponse($this->status, $this->errorBody));
			}
			return new CollectionTestResponse();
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
	function collectionFixture(): array {
		$client = new CollectionTestClient();
		$session = new CollectionTestSession();
		$proxy = new VaultwardenProxyService($client, $session, new \OCA\NcBitwarden\Service\UserSettingsService());
		$controller = new VaultwardenApiController('nc_bitwarden', new class implements \OCP\IRequest {},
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
	echo "Collection delete: $passed regression checks passed.\n";
}
