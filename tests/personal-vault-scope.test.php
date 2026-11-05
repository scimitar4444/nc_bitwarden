<?php

declare(strict_types=1);

namespace OCP { interface IConfig {} interface IRequest {} }
namespace Psr\Log { interface LoggerInterface {} }
namespace OCP\AppFramework {
	class Controller {
		public function __construct(string $name, protected \OCP\IRequest $request) {}
	}
}
namespace OCP\AppFramework\Http {
	class JSONResponse {
		public array $headers = [];
		public function __construct(public array $data, public int $status = 200) {}
		public function addHeader(string $name, string $value): void { $this->headers[$name] = $value; }
	}
	class DataDownloadResponse {
		public function __construct(public string $data, mixed ...$args) {}
	}
}
namespace OCA\NcBitwarden\Service {
	class SsoService {}
	class VaultwardenProxyService {
		public array $calls = [];
		public array $cipher = ['id' => 'own', 'organizationId' => null];
		public array $sync = [];
		public array $list = [];
		public function apiRequest(string $user, string $method, string $path, array $body = []): array {
			$this->calls[] = [$method, $path, $body];
			if (str_starts_with($path, '/sync?')) return $this->sync;
			if ($path === '/ciphers' && $method === 'GET') return $this->list;
			return $this->cipher;
		}
		public function downloadAttachment(mixed ...$args): string {
			$this->calls[] = ['BINARY', 'download'];
			return 'synthetic-encrypted-bytes';
		}
	}
}
namespace {
	use OCA\NcBitwarden\Controller\VaultwardenApiController as Controller;
	use OCA\NcBitwarden\Service\PersonalVaultScope as Scope;
	use OCA\NcBitwarden\Service\VaultwardenProxyService;
	require __DIR__ . '/../lib/Service/PersonalVaultScope.php';
	require __DIR__ . '/../lib/Service/ZentralNativeClient.php';
	require __DIR__ . '/../lib/Controller/VaultwardenApiController.php';
	$passed = 0;
	function verify(bool $condition, string $name): void {
		global $passed;
		if (!$condition) throw new \RuntimeException($name);
		$passed++;
	}
	function fixture(bool $native = true, array $params = [], bool $headerOnly = false, ?string $agent = null): array {
		$request = new class($native, $params, $headerOnly, $agent) implements \OCP\IRequest {
			public function __construct(private bool $native, private array $params, private bool $headerOnly, private ?string $agent) {}
			public function getHeader(string $name): string {
				return $name === 'User-Agent' ? ($this->agent ?? ($this->native ? 'MissionLebenPortal/0.27.0 MissionLebenBuild/112 MissionLebenMode/personal MissionLebenEnrollment/personal-employee MissionLebenWardenRelay/1 MissionLebenWardenNative/1 MissionLebenWardenResume/1 MissionLebenWardenPersonal/1' : 'Chrome/150'))
					: ($this->headerOnly && $name === 'X-Warden-Vault-Scope' ? 'personal' : '');
			}
			public function getParams(): array { return $this->params; }
			public function throwDecodingExceptionIfAny(): void {}
		};
		$proxy = new VaultwardenProxyService();
		$controller = new Controller('nc_bitwarden', $request, $proxy,
			new \OCA\NcBitwarden\Service\SsoService(), new class implements \OCP\IConfig {},
			new class implements \Psr\Log\LoggerInterface { public function error(mixed ...$args): void {} }, 'synthetic-user');
		return [$controller, $proxy];
	}
	$own = ['id' => 'own', 'organizationId' => null];
	$org = ['id' => 'org', 'organizationId' => 'shared-org'];
	foreach ([$own, ['OrganizationId' => '']] as $cipher) verify(Scope::isPersonal($cipher), 'Explicit personal ownership');
	foreach ([$org, [], ['organizationId' => false], ['organizationId' => []], ['organizationId' => null, 'OrganizationId' => 'org'], ['organizationId' => null, 'collectionIds' => ['orphan']]] as $cipher) {
		verify(!Scope::isPersonal($cipher), 'Unknown/malformed/contradictory ownership fails closed');
	}
	$sync = ['profile' => ['id' => 'me', 'email' => 'me@example.test', 'privateKey' => 'own-encrypted-rsa',
		'organizations' => [['id' => 'org', 'key' => 'org-encrypted-key']], 'providers' => [['name' => 'private-provider']],
		'futureOrgData' => 'must-not-leak'], 'ciphers' => [$own, $org], 'folders' => [['id' => 'folder']],
		'collections' => [['id' => 'org-collection']], 'policies' => [['organizationId' => 'org']],
		'userDecryption' => ['masterPasswordUnlock' => []], 'futureOrganizationField' => 'must-not-leak'];
	[$controller, $proxy] = fixture(); $proxy->sync = $sync;
	$result = $controller->sync();
	verify($result->status === 200 && $result->data['ciphers'] === [$own], 'Native sync delivers personal ciphers only');
	verify($result->headers['Cache-Control'] === 'no-store, private' && str_contains($result->headers['Vary'], 'X-Warden-Vault-Scope'), 'Scoped and browser responses cannot share cached sensitive bodies');
	verify($result->data['profile']['privateKey'] === 'own-encrypted-rsa', 'Own RSA key remains for existing unlock verification');
	verify($result->data['profile']['organizations'] === [] && $result->data['profile']['providers'] === [], 'No organization keys or provider metadata delivered');
	verify(!isset($result->data['futureOrganizationField'], $result->data['profile']['futureOrgData'])
		&& $result->data['collections'] === [] && $result->data['policies'] === [], 'Projection allowlists known personal containers');
	verify($result->data['folders'] === $sync['folders'] && $result->data['userDecryption'] === $sync['userDecryption'], 'Own folders/KDF unlock metadata preserved');
	[$controller, $proxy] = fixture(false); $proxy->sync = $sync;
	verify($controller->sync()->data === $sync, 'Ordinary browser receives original full permitted response');
	[$controller, $proxy] = fixture(false, [], true); $proxy->sync = $sync;
	verify($controller->sync()->data === $sync, 'Header alone does not activate the new native product mode');
	$oldAgent = 'MissionLebenPortal/0.26.0 MissionLebenBuild/111 MissionLebenMode/personal MissionLebenEnrollment/personal-employee MissionLebenWardenRelay/1 MissionLebenWardenNative/1 MissionLebenWardenResume/1';
	[$controller, $proxy] = fixture(true, [], false, $oldAgent); $proxy->sync = $sync;
	verify($controller->sync()->data === $sync, 'Installed 0.26 without new feature marker retains its prior authorized scope');
	foreach ([$oldAgent . ' MissionLebenWardenPersonal/2', $oldAgent . ' MissionLebenWardenPersonal/1 MissionLebenWardenPersonal/1'] as $agent) {
		[$controller, $proxy] = fixture(true, [], false, $agent);
		verify($controller->sync()->status === 403 && $proxy->calls === [], 'Malformed personal marker cannot fall back to a full sync');
	}
	foreach ([[$own, $org], ['data' => [$own, $org], 'object' => 'list'], ['Data' => [$own, $org]]] as $list) {
		[$controller, $proxy] = fixture(); $proxy->list = $list;
		$data = $controller->getCiphers()->data;
		verify(($data['data'] ?? $data['Data'] ?? $data) === [$own], 'Cipher list lower/Pascal/list shape projected');
	}
	$actions = ['getCipher' => ['org'], 'updateCipher' => ['org'], 'updateCipherPartial' => ['org'],
		'trashCipher' => ['org'], 'restoreCipher' => ['org'], 'deleteCipher' => ['org'],
		'createAttachment' => ['org'], 'deleteAttachment' => ['org', 'attachment'],
		'downloadAttachment' => ['org', 'attachment'], 'uploadAttachment' => ['org', 'attachment']];
	foreach ($actions as $method => $args) {
		[$controller, $proxy] = fixture(); $proxy->cipher = $org;
		verify($controller->$method(...$args)->status === 403, 'Reject organization target: ' . $method);
		verify(count($proxy->calls) === 1 && $proxy->calls[0][0] === 'GET', 'No write/binary transfer for org target: ' . $method);
	}
	foreach (['createOrganizationCipher' => [], 'shareCipher' => ['own'], 'updateCipherCollections' => ['own'],
		'getCollectionDetails' => ['org', 'collection'], 'createCollection' => ['org'],
		'updateCollectionPost' => ['org', 'collection'], 'updateCollectionPut' => ['org', 'collection'],
		'deleteCollectionPost' => ['org', 'collection'], 'deleteCollectionDelete' => ['org', 'collection']] as $method => $args) {
		[$controller, $proxy] = fixture();
		verify($controller->$method(...$args)->status === 403 && $proxy->calls === [], 'No upstream organization action: ' . $method);
	}
	foreach ([['organizationId' => 'org'], ['OrganizationId' => 'org'], ['cipher' => ['organizationId' => 'org']], ['collectionIds' => ['collection']]] as $body) {
		foreach (['createCipher', 'updateCipher', 'updateCipherPartial'] as $method) {
			[$controller, $proxy] = fixture(true, $body);
			verify($controller->$method('own')->status === 403 && $proxy->calls === [], 'Reject org destination before stripping fields: ' . $method);
		}
	}
	foreach (['own/../../organizations/org', 'own%2Fshare', 'own?x', 'own/attachment/other/delete'] as $id) {
		[$controller, $proxy] = fixture();
		verify($controller->updateCipher($id)->status === 403 && $proxy->calls === [], 'Reject noncanonical path before ownership lookup');
	}
	foreach (['createCipher', 'updateCipher', 'updateCipherPartial', 'trashCipher', 'restoreCipher', 'deleteCipher'] as $method) {
		[$controller, $proxy] = fixture(true, ['organizationId' => null, 'collectionIds' => []]);
		verify($controller->$method('own')->status === 200, 'Personal action works: ' . $method);
	}
	[$controller, $proxy] = fixture();
	verify($controller->downloadAttachment('own', 'attachment')->data === 'synthetic-encrypted-bytes', 'Personal attachment still downloads after target check');
	[$controller, $proxy] = fixture(false); $proxy->cipher = $org;
	verify($controller->updateCipher('org')->status === 200 && count($proxy->calls) === 1, 'Browser org write unchanged without extra lookup');
	echo "Personal vault scope: $passed cases passed.\n";
}
