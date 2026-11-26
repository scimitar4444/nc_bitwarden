<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\Service;

use JsonException;
use OCP\Http\Client\IClientService;
use OCP\ISession;

final class VaultwardenProxyService {
	private const SESSION_TOKEN_KEY = 'bw_access_token';
	private const SESSION_REFRESH_KEY = 'bw_refresh_token';
	private const SESSION_EXPIRY_KEY = 'bw_token_expiry';
	private const SESSION_PROVIDER_KEY = 'bw_provider_fingerprint';

	private const CLIENT_VERSION = '2026.7.0';

	private array $baseOptions = [
		'allow_redirects' => false,
		'timeout' => 15,
		'connect_timeout' => 10,
	];

	public function __construct(
		private IClientService $httpClientService,
		private ISession $session,
		private UserSettingsService $settingsService,
	) {
	}

	public function organizationEnrollment(
		string $userId,
		OrganizationEnrollmentClient $client,
		string $operation,
		array $confirmations = [],
	): array {
		$this->ensureValidToken($userId);
		$urls = $this->settingsService->getApiUrls($userId);
		return $client->execute($operation, (string)$this->session->get(self::SESSION_TOKEN_KEY), $urls['api'], $confirmations);
	}

	private function clientHeaders(array $headers = []): array {
		return array_merge(
			[
				'Bitwarden-Client-Version' => self::CLIENT_VERSION,
			],
			$headers,
		);
	}

	/**
	 * Retrieve provider KDF parameters.
	 */
	public function prelogin(string $userId, string $email): array {
		$this->assertClassicLoginAllowed($userId);
		return $this->preloginForEmail($userId, $email);
	}

	public function ownTwoFactorParameters(string $userId): array {
		$profile = $this->apiRequest($userId, 'GET', '/accounts/profile');
		$email = (string)($profile['email'] ?? $profile['Email'] ?? '');
		$id = (string)($profile['id'] ?? $profile['Id'] ?? '');
		if ($id === '' || filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
			throw new \RuntimeException('Authenticated account could not be verified.', 502);
		}
		return ['accountId' => $id, 'email' => $email, 'kdf' => $this->preloginForEmail($userId, $email)];
	}

	public function assertSecuritySetupAccount(string $userId, string $expected): void {
		$profile = $this->apiRequest($userId, 'GET', '/accounts/profile');
		$id = (string)($profile['id'] ?? $profile['Id'] ?? '');
		if ($expected === '' || $id === '' || !hash_equals($id, $expected)) {
			throw new \RuntimeException('The authenticated account has changed.', 409);
		}
	}

	private function preloginForEmail(string $userId, string $email): array {
		$email = trim($email);

		if (
			$email === ''
			|| filter_var($email, FILTER_VALIDATE_EMAIL) === false
		) {
			throw new \RuntimeException(
				'Ungültige E-Mail-Adresse.',
				400,
			);
		}

		$urls = $this->settingsService->getApiUrls($userId);
		$client = $this->httpClientService->newClient();

		try {
			$response = $client->post(
				$urls['identity'] . '/accounts/prelogin',
				array_merge(
					$this->baseOptions,
					[
						'json' => ['email' => $email],
						'headers' => $this->clientHeaders([
							'Content-Type' => 'application/json',
						]),
					],
				),
			);

			return $this->decodeJsonBody(
				$response->getBody(),
				'Prelogin-Antwort',
			);
		} catch (\Exception $exception) {
			$status = (int)$exception->getCode();

			throw new \RuntimeException(
				$this->extractErrorMessage($exception),
				$status >= 400 && $status <= 599
					? $status
					: 0,
				$exception,
			);
		}
	}

	/**
	 * OAuth2 password-grant login.
	 */
	public function login(
		string $userId,
		array $credentials,
	): array {
		$this->session->remove('bw_sso_nextcloud_user_id');
		$this->session->remove('bw_sso_login_id');
		$this->session->remove('bw_sso_provider_fingerprint');
		$this->assertClassicLoginAllowed($userId);

		$email = trim(
			(string)($credentials['email'] ?? ''),
		);
		$passwordHash = trim(
			(string)($credentials['passwordHash'] ?? ''),
		);

		if ($email === '' || $passwordHash === '') {
			throw new \RuntimeException(
				'E-Mail-Adresse und Passwort-Hash sind erforderlich.',
				400,
			);
		}

		$urls = $this->settingsService->getApiUrls($userId);
		$settings = $this->settingsService->getSettings($userId);
		$client = $this->httpClientService->newClient();

		$formParams = [
			'grant_type' => 'password',
			'username' => $email,
			'password' => $passwordHash,
			'scope' => 'api offline_access',
			'client_id' => 'web',
			'deviceType' => 10,
			'deviceIdentifier' => $settings['device_id'],
			'deviceName' => 'Nextcloud Warden',
		];

		if (!empty($credentials['twoFactorToken'])) {
			$formParams['twoFactorProvider'] = (int)(
				$credentials['twoFactorProvider'] ?? 0
			);
			$formParams['twoFactorToken'] = trim(
				(string)$credentials['twoFactorToken'],
			);
			$formParams['twoFactorRemember']
				= !empty($credentials['twoFactorRemember'])
					? '1'
					: '0';
		}

		try {
			$response = $client->post(
				$urls['identity'] . '/connect/token',
				array_merge(
					$this->baseOptions,
					[
						'headers' => $this->clientHeaders(),
						'form_params' => $formParams,
					],
				),
			);
		} catch (\Exception $exception) {
			if (
				method_exists($exception, 'getResponse')
				&& ($errorResponse = $exception->getResponse()) !== null
			) {
				$body = $this->decodeJsonBodyTolerantly(
					$errorResponse->getBody(),
				);

				$customResponse = is_array($body)
					? (
						$body['CustomResponse']
						?? $body['customResponse']
						?? []
					)
					: [];

				$providers = is_array($body)
					? (
						$body['TwoFactorProviders']
						?? $body['twoFactorProviders']
						?? $customResponse['TwoFactorProviders']
						?? $customResponse['twoFactorProviders']
						?? null
					)
					: null;

				if (is_array($providers)) {
					return [
						'twoFactorRequired' => true,
						'twoFactorProviders' => array_values(
							array_unique(
								array_map('intval', $providers),
							),
						),
						'error' => $body['error'] ?? 'invalid_grant',
						'error_description'
							=> $body['error_description']
							?? 'Two factor required.',
					];
				}
			}

			throw new \RuntimeException(
				$this->extractErrorMessage($exception),
				0,
				$exception,
			);
		}

		$data = $this->decodeJsonBody(
			$response->getBody(),
			'Login-Antwort',
		);

		if (empty($data['access_token'])) {
			throw new \RuntimeException(
				(string)(
					$data['error_description']
					?? $data['error']
					?? 'Login fehlgeschlagen'
				),
			);
		}

		$this->storeTokenResponse($urls, $data);

		/*
		 * Tokens remain in the server-side Nextcloud session.
		 */
		unset(
			$data['access_token'],
			$data['refresh_token'],
			$data['token_type'],
			$data['expires_in'],
			$data['scope'],
		);

		return $data;
	}

	public function refreshToken(string $userId): void {
		$this->assertTokenProviderMatches($userId);

		$refreshToken = trim(
			(string)($this->session->get(
				self::SESSION_REFRESH_KEY,
			) ?? ''),
		);

		if ($refreshToken === '') {
			throw new \RuntimeException(
				'Kein Refresh-Token – bitte erneut einloggen.',
				401,
			);
		}

		$urls = $this->settingsService->getApiUrls($userId);
		$client = $this->httpClientService->newClient();

		try {
			$response = $client->post(
				$urls['identity'] . '/connect/token',
				array_merge(
					$this->baseOptions,
					[
						'headers' => $this->clientHeaders(),
						'form_params' => [
							'grant_type' => 'refresh_token',
							'refresh_token' => $refreshToken,
							'client_id' => 'web',
						],
					],
				),
			);

			$data = $this->decodeJsonBody(
				$response->getBody(),
				'Token-Refresh-Antwort',
			);

			if (empty($data['access_token'])) {
				throw new \RuntimeException(
					'Ungültige Antwort beim Erneuern der Sitzung.',
					502,
				);
			}
		} catch (\Exception $exception) {
			$this->logout();

			throw new \RuntimeException(
				$this->extractErrorMessage($exception),
				401,
				$exception,
			);
		}

		$this->session->set(
			self::SESSION_TOKEN_KEY,
			(string)$data['access_token'],
		);
		$this->session->set(
			self::SESSION_EXPIRY_KEY,
			time() + $this->expiresIn($data),
		);

		if (!empty($data['refresh_token'])) {
			$this->session->set(
				self::SESSION_REFRESH_KEY,
				(string)$data['refresh_token'],
			);
		}
	}

	public function logout(): void {
		$this->session->remove('bw_sso_nextcloud_user_id');
		$this->session->remove('bw_sso_login_id');
		$this->session->remove('bw_sso_provider_fingerprint');
		$this->session->remove(self::SESSION_TOKEN_KEY);
		$this->session->remove(self::SESSION_REFRESH_KEY);
		$this->session->remove(self::SESSION_EXPIRY_KEY);
		$this->session->remove(self::SESSION_PROVIDER_KEY);
	}

	/**
	 * Proxy a JSON Vault API request.
	 */
	public function apiRequest(
		string $userId,
		string $method,
		string $path,
		array $body = [],
	): array {
		$this->ensureValidToken($userId);

		$urls = $this->settingsService->getApiUrls($userId);
		$token = (string)$this->session->get(
			self::SESSION_TOKEN_KEY,
		);
		$client = $this->httpClientService->newClient();

		$options = array_merge(
			$this->baseOptions,
			[
				'headers' => $this->clientHeaders([
					'Authorization' => 'Bearer ' . $token,
					'Content-Type' => 'application/json',
				]),
			],
		);

		if ($body !== []) {
			$options['json'] = $body;
		}

		try {
			$response = match (strtoupper($method)) {
				'GET' => $client->get(
					$urls['api'] . $path,
					$options,
				),
				'POST' => $client->post(
					$urls['api'] . $path,
					$options,
				),
				'PUT' => $client->put(
					$urls['api'] . $path,
					$options,
				),
				'DELETE' => $client->delete(
					$urls['api'] . $path,
					$options,
				),
				default => throw new \InvalidArgumentException(
					"Unbekannte HTTP-Methode: {$method}",
				),
			};
		} catch (\Exception $exception) {
			throw $this->wrappedApiException($exception);
		}

		return $this->decodeJsonBody(
			$response->getBody(),
			'Vault-API-Antwort',
			true,
		);
	}

	/**
	 * Upload browser-encrypted attachment data.
	 */
	public function uploadAttachment(
		string $userId,
		string $cipherId,
		string $attachmentId,
		string $temporaryPath,
		string $encryptedFileName,
	): array {
		$this->ensureValidToken($userId);

		$urls = $this->settingsService->getApiUrls($userId);
		$token = (string)$this->session->get(
			self::SESSION_TOKEN_KEY,
		);
		$client = $this->httpClientService->newClient();
		$handle = fopen($temporaryPath, 'rb');

		if ($handle === false) {
			throw new \RuntimeException(
				'Die verschlüsselte Upload-Datei konnte nicht geöffnet werden.',
			);
		}

		$options = array_merge(
			$this->baseOptions,
			[
				'timeout' => 300,
				'connect_timeout' => 20,
				'headers' => $this->clientHeaders([
					'Authorization' => 'Bearer ' . $token,
				]),
				'multipart' => [
					[
						'name' => 'data',
						'contents' => $handle,
						'filename'
							=> $encryptedFileName !== ''
								? $encryptedFileName
								: 'data',
						'headers' => [
							'Content-Type'
								=> 'application/octet-stream',
						],
					],
				],
			],
		);

		try {
			$response = $client->post(
				$urls['api']
				. "/ciphers/{$cipherId}"
				. "/attachment/{$attachmentId}",
				$options,
			);
		} catch (\Exception $exception) {
			throw $this->wrappedApiException($exception);
		} finally {
			if (is_resource($handle)) {
				fclose($handle);
			}
		}

		return $this->decodeJsonBody(
			$response->getBody(),
			'Anhangs-Upload-Antwort',
			true,
		);
	}

	/**
	 * Download only the encrypted attachment bytes.
	 */
	public function downloadAttachment(
		string $userId,
		string $cipherId,
		string $attachmentId,
	): string {
		$this->ensureValidToken($userId);

		$urls = $this->settingsService->getApiUrls($userId);
		$token = (string)$this->session->get(
			self::SESSION_TOKEN_KEY,
		);
		$client = $this->httpClientService->newClient();

		$metadataOptions = array_merge(
			$this->baseOptions,
			[
				'timeout' => 60,
				'connect_timeout' => 20,
				'headers' => $this->clientHeaders([
					'Authorization' => 'Bearer ' . $token,
					'Accept' => 'application/json',
				]),
			],
		);

		$metadataUrl = $urls['api']
			. "/ciphers/{$cipherId}"
			. "/attachment/{$attachmentId}";

		try {
			$metadataResponse = $client->get(
				$metadataUrl,
				$metadataOptions,
			);
		} catch (\Exception $exception) {
			throw $this->wrappedApiException($exception);
		}

		$metadata = $this->decodeJsonBody(
			$metadataResponse->getBody(),
			'Anhangs-Metadaten',
		);

		$downloadUrl
			= $metadata['url']
			?? $metadata['Url']
			?? null;

		if (
			!is_string($downloadUrl)
			|| trim($downloadUrl) === ''
		) {
			throw new \RuntimeException(
				'Vaultwarden hat keine Download-URL '
				. 'für den Anhang zurückgegeben.',
				502,
			);
		}

		$downloadUrl = trim($downloadUrl);

		if (str_starts_with($downloadUrl, '/')) {
			$apiParts = parse_url($urls['api']);
			$scheme = $apiParts['scheme'] ?? null;
			$host = $apiParts['host'] ?? null;
			$port = isset($apiParts['port'])
				? ':' . $apiParts['port']
				: '';

			if (!$scheme || !$host) {
				throw new \RuntimeException(
					'Die Vaultwarden-API-Adresse ist ungültig.',
					502,
				);
			}

			$downloadUrl
				= $scheme
				. '://'
				. $host
				. $port
				. $downloadUrl;
		}

		if (
			strtolower((string)parse_url(
				$downloadUrl,
				PHP_URL_SCHEME,
			)) !== 'https'
		) {
			throw new \RuntimeException(
				'The attachment download URL must use HTTPS.',
				502,
			);
		}

		$this->assertSafeDownloadUrl(
			$downloadUrl,
			$urls['api'],
		);

		$downloadOptions = array_merge(
			$this->baseOptions,
			[
				'timeout' => 300,
				'connect_timeout' => 20,
				'allow_redirects' => false,
			],
		);

		try {
			$fileResponse = $client->get(
				$downloadUrl,
				$downloadOptions,
			);
		} catch (\Exception $exception) {
			throw $this->wrappedApiException($exception);
		}

		$statusCode = (int)$fileResponse->getStatusCode();

		if ($statusCode >= 300 && $statusCode <= 399) {
			throw new \RuntimeException(
				'Attachment download redirects are not allowed.',
				502,
			);
		}

		return $this->responseBodyToString(
			$fileResponse->getBody(),
		);
	}

	private function storeTokenResponse(
		array $urls,
		array $data,
	): void {
		$this->session->set(
			self::SESSION_TOKEN_KEY,
			(string)$data['access_token'],
		);
		$this->session->set(
			self::SESSION_EXPIRY_KEY,
			time() + $this->expiresIn($data),
		);

		if (!empty($data['refresh_token'])) {
			$this->session->set(
				self::SESSION_REFRESH_KEY,
				(string)$data['refresh_token'],
			);
		} else {
			$this->session->remove(
				self::SESSION_REFRESH_KEY,
			);
		}

		$this->session->set(
			self::SESSION_PROVIDER_KEY,
			$this->providerFingerprintFromUrls($urls),
		);
	}

	private function expiresIn(array $data): int {
		$expiresIn = filter_var(
			$data['expires_in'] ?? 3600,
			FILTER_VALIDATE_INT,
			[
				'options' => [
					'min_range' => 1,
					'max_range' => 86400,
				],
			],
		);

		return $expiresIn === false
			? 3600
			: $expiresIn;
	}

	private function assertSafeDownloadUrl(
		string $url,
		string $providerApiUrl,
	): void {
		$parts = parse_url($url);
		$providerParts = parse_url($providerApiUrl);

		if (
			$parts === false
			|| strtolower((string)($parts['scheme'] ?? '')) !== 'https'
			|| empty($parts['host'])
			|| isset($parts['user'])
			|| isset($parts['pass'])
		) {
			throw new \RuntimeException(
				'The attachment download URL is invalid.',
				502,
			);
		}

		if (
			$providerParts === false
			|| empty($providerParts['host'])
		) {
			throw new \RuntimeException(
				'The configured provider URL is invalid.',
				502,
			);
		}

		$host = strtolower(
			rtrim((string)$parts['host'], '.'),
		);
		$providerHost = strtolower(
			rtrim((string)$providerParts['host'], '.'),
		);

		$downloadPort = isset($parts['port'])
			? (int)$parts['port']
			: 443;
		$providerPort = isset($providerParts['port'])
			? (int)$providerParts['port']
			: 443;

		$isProviderEndpoint = (
			hash_equals($providerHost, $host)
			&& $providerPort === $downloadPort
		);

		if (
			filter_var($host, FILTER_VALIDATE_IP) !== false
			&& !$isProviderEndpoint
		) {
			throw new \RuntimeException(
				'IP addresses are not allowed in external attachment download URLs.',
				502,
			);
		}

		foreach (
			[
				'localhost',
				'.local',
				'.internal',
				'.lan',
				'.corp',
				'.home',
			] as $blockedSuffix
		) {
			if (
				!$isProviderEndpoint
				&& (
					$host === ltrim($blockedSuffix, '.')
					|| str_ends_with($host, $blockedSuffix)
				)
			) {
				throw new \RuntimeException(
					'Private external attachment download hosts are not allowed.',
					502,
				);
			}
		}

		$addresses = [];
		$records = @dns_get_record(
			$host,
			DNS_A | DNS_AAAA,
		);

		if (is_array($records)) {
			foreach ($records as $record) {
				$address
					= $record['ip']
					?? $record['ipv6']
					?? null;

				if (is_string($address)) {
					$addresses[] = $address;
				}
			}
		}

		if ($addresses === []) {
			$ipv4Addresses = @gethostbynamel($host);

			if (is_array($ipv4Addresses)) {
				$addresses = $ipv4Addresses;
			}
		}

		if ($addresses === []) {
			throw new \RuntimeException(
				'The attachment download host could not be resolved.',
				502,
			);
		}

		if ($isProviderEndpoint) {
			return;
		}

		foreach (array_unique($addresses) as $address) {
			if (
				filter_var(
					$address,
					FILTER_VALIDATE_IP,
					FILTER_FLAG_NO_PRIV_RANGE
					| FILTER_FLAG_NO_RES_RANGE,
				) === false
			) {
				throw new \RuntimeException(
					'The external attachment download host resolves to a private or reserved address.',
					502,
				);
			}
		}
	}

	private function wrappedApiException(
		\Exception $exception,
	): \RuntimeException {
		$status = 502;

		if (
			method_exists($exception, 'getResponse')
			&& ($response = $exception->getResponse()) !== null
		) {
			$upstreamStatus = (int)$response->getStatusCode();

			if (
				$upstreamStatus >= 400
				&& $upstreamStatus <= 599
			) {
				$status = $upstreamStatus;
			}
		}

		return new \RuntimeException(
			$this->extractErrorMessage($exception),
			$status,
			$exception,
		);
	}

	private function providerFingerprint(
		string $userId,
	): string {
		return $this->providerFingerprintFromUrls(
			$this->settingsService->getApiUrls($userId),
		);
	}

	private function providerFingerprintFromUrls(
		array $urls,
	): string {
		$identity = rtrim(
			(string)($urls['identity'] ?? ''),
			'/',
		);
		$api = rtrim(
			(string)($urls['api'] ?? ''),
			'/',
		);

		if ($identity === '' || $api === '') {
			throw new \RuntimeException(
				'Die Provider-Adressen sind ungültig.',
				500,
			);
		}

		return hash(
			'sha256',
			$identity . "\n" . $api,
		);
	}

	private function assertTokenProviderMatches(
		string $userId,
	): void {
		$storedFingerprint = (string)(
			$this->session->get(
				self::SESSION_PROVIDER_KEY,
			) ?? ''
		);
		$expectedFingerprint = $this->providerFingerprint(
			$userId,
		);

		if (
			$storedFingerprint === ''
			|| !hash_equals(
				$expectedFingerprint,
				$storedFingerprint,
			)
		) {
			$this->logout();

			throw new \RuntimeException(
				'Die Warden-Sitzung gehört zu einem '
				. 'anderen oder nicht mehr gültigen '
				. 'Provider. Bitte erneut anmelden.',
				401,
			);
		}
	}

	private function assertClassicLoginAllowed(
		string $userId,
	): void {
		$settings = $this->settingsService->getSettings(
			$userId,
		);

		if (
			($settings['classic_login_allowed'] ?? false) !== true
		) {
			throw new \RuntimeException(
				'Die klassische Anmeldung wurde '
				. 'vom Administrator deaktiviert.',
				403,
			);
		}
	}

	private function ensureValidToken(string $userId): void {
		$token = trim(
			(string)(
				$this->session->get(
					self::SESSION_TOKEN_KEY,
				) ?? ''
			),
		);

		if ($token === '') {
			$this->logout();

			throw new \RuntimeException(
				'Keine aktive Warden-Sitzung vorhanden.',
				401,
			);
		}

		$this->assertTokenProviderMatches($userId);

		$expiry = (int)(
			$this->session->get(
				self::SESSION_EXPIRY_KEY,
			) ?? 0
		);

		if (time() >= ($expiry - 60)) {
			$this->refreshToken($userId);
		}
	}

	private function decodeJsonBody(
		mixed $body,
		string $context,
		bool $allowEmpty = false,
	): array {
		$bodyString = $this->responseBodyToString($body);

		if ($bodyString === '') {
			if ($allowEmpty) {
				return [];
			}

			throw new \RuntimeException(
				"{$context} ist leer.",
				502,
			);
		}

		try {
			$decoded = json_decode(
				$bodyString,
				true,
				512,
				JSON_THROW_ON_ERROR,
			);
		} catch (JsonException $exception) {
			throw new \RuntimeException(
				"{$context} enthält ungültiges JSON.",
				502,
				$exception,
			);
		}

		if (!is_array($decoded)) {
			throw new \RuntimeException(
				"{$context} enthält kein JSON-Objekt.",
				502,
			);
		}

		return $decoded;
	}

	private function decodeJsonBodyTolerantly(
		mixed $body,
	): ?array {
		$bodyString = $this->responseBodyToString($body);

		if ($bodyString === '') {
			return null;
		}

		try {
			$decoded = json_decode(
				$bodyString,
				true,
				512,
				JSON_THROW_ON_ERROR,
			);
		} catch (JsonException) {
			return null;
		}

		return is_array($decoded)
			? $decoded
			: null;
	}

	/**
	 * Convert a Nextcloud HTTP response body into a string.
	 */
	private function responseBodyToString(mixed $body): string {
		if (is_resource($body)) {
			$contents = stream_get_contents($body);

			return $contents === false ? '' : $contents;
		}

		if (is_string($body)) {
			return $body;
		}

		if (
			is_object($body)
			&& method_exists($body, 'getContents')
		) {
			try {
				$contents = $body->getContents();

				return is_string($contents)
					? $contents
					: '';
			} catch (\Throwable) {
				return '';
			}
		}

		if (
			is_object($body)
			&& method_exists($body, '__toString')
		) {
			try {
				return (string)$body;
			} catch (\Throwable) {
				return '';
			}
		}

		return '';
	}

	private function extractErrorMessage(
		\Exception $exception,
	): string {
		if (
			method_exists($exception, 'getResponse')
			&& ($response = $exception->getResponse()) !== null
		) {
			$data = $this->decodeJsonBodyTolerantly(
				$response->getBody(),
			);

			if (is_array($data)) {
				foreach (
					[
						'error_description',
						'message',
						'error',
					] as $key
				) {
					if (
						isset($data[$key])
						&& is_scalar($data[$key])
					) {
						return (string)$data[$key];
					}
				}
			}

			if ((int)$response->getStatusCode() === 404) {
				return 'Die angefragte Ressource oder der API-Endpunkt '
				. 'wurde nicht gefunden (404).';
			}
		}

		return $exception->getMessage();
	}
}
