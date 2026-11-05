<?php

declare(strict_types=1);

namespace OCA\NcBitwarden\Service;

/** A subtractive response/action scope, never an account authorization. */
final class PersonalVaultScope {
	public static function isPersonal(array $cipher): bool {
		$found = false;
		foreach ($cipher as $name => $value) {
			if (strtolower((string)$name) === 'collectionids' && $value !== [] && $value !== null) {
				return false;
			}
			if (strtolower((string)$name) === 'organizationid') {
				$found = true;
				if ($value !== null && $value !== '') {
					return false;
				}
			}
		}
		// Missing or contradictory ownership is not evidence of a personal item.
		return $found;
	}

	public static function projectSync(array $sync): array {
		$result = [];
		foreach ($sync as $name => $value) {
			switch (strtolower((string)$name)) {
				case 'profile':
					$result[$name] = self::projectProfile(is_array($value) ? $value : []);
					break;
				case 'ciphers':
					$result[$name] = self::personalItems(is_array($value) ? $value : []);
					break;
				case 'folders':
				case 'userdecryption':
				case 'object':
					$result[$name] = $value;
					break;
				case 'collections':
				case 'policies':
					$result[$name] = [];
					break;
			}
		}
		return $result;
	}

	private static function projectProfile(array $profile): array {
		$ownFields = ['id', 'name', 'email', 'emailverified', 'premium', 'masterpasswordhint',
			'culture', 'twofactorenabled', 'key', 'privatekey', 'securitystamp', 'kdf',
			'kdfiterations', 'kdfmemory', 'kdfparallelism', 'userdecryptionoptions',
			'accountkeys', 'forcepasswordreset', 'useskeyconnector', 'creationdate',
			'revisiondate', 'verifydevices', 'object'];
		$result = [];
		foreach ($profile as $name => $value) {
			$normalized = strtolower((string)$name);
			if (in_array($normalized, $ownFields, true)) {
				$result[$name] = $value;
			} elseif ($normalized === 'organizations' || $normalized === 'providers') {
				$result[$name] = [];
			}
		}
		return $result;
	}

	public static function personalItems(array $items): array {
		return array_values(array_filter($items, static fn ($item): bool => is_array($item) && self::isPersonal($item)));
	}

	public static function assertPersonalBody(array $body): void {
		foreach ($body as $name => $value) {
			$normalized = strtolower((string)$name);
			if (($normalized === 'organizationid' && $value !== null && $value !== '')
				|| ($normalized === 'collectionids' && $value !== [] && $value !== null)) {
				self::deny();
			}
			if (is_array($value)) {
				self::assertPersonalBody($value);
			}
		}
	}

	public static function deny(): never {
		throw new \RuntimeException('In Zentral ist nur der persönliche Tresor verfügbar. Gemeinsame Einträge kannst du im Browser bearbeiten.', 403);
	}
}
