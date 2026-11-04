<?php
/** @var \OCP\IL10N $l */
/** @var array $_ */
?>
<section class="bw-native-update" aria-labelledby="bw-native-update-title">
	<?php if ($_['reason'] === 'update'): ?>
	<h1 id="bw-native-update-title"><?php p($l->t('Update Zentral to use Warden')); ?></h1>
	<p><?php p($l->t('Warden on your phone needs Zentral version %s or newer.', [$_['minimumVersion']])); ?></p>
	<p><?php p($l->t('Install the current app update. Then open Zentral and choose Warden again.')); ?></p>
	<?php if (is_string($_['downloadUrl'] ?? null)): ?>
		<a class="button primary" href="<?php p($_['downloadUrl']); ?>" rel="noreferrer" referrerpolicy="no-referrer">
			<?php p($l->t('Download update')); ?>
		</a>
	<?php else: ?>
		<p role="status"><?php p($l->t('The app update is being prepared. Please try again later.')); ?></p>
	<?php endif; ?>
	<p><?php p($l->t('Your vault and existing phone connection are kept.')); ?></p>
	<?php elseif ($_['reason'] === 'profile'): ?>
	<h1 id="bw-native-update-title"><?php p($l->t('Use Warden on a personally assigned employee phone')); ?></h1>
	<p><?php p($l->t('The Warden phone connection is intended for personally assigned employee phones.')); ?></p>
	<p><?php p($l->t('This app registration is not recognized as a personal employee phone. Contact IT if that is unexpected.')); ?></p>
	<?php elseif ($_['reason'] === 'unavailable'): ?>
	<h1 id="bw-native-update-title"><?php p($l->t('Warden phone access is not available')); ?></h1>
	<p><?php p($l->t('Warden phone access has not been enabled for this app. Please contact IT.')); ?></p>
	<?php else: ?>
	<h1 id="bw-native-update-title"><?php p($l->t('Warden cannot use this app connection')); ?></h1>
	<p><?php p($l->t('This app or its Android WebView does not provide the required Warden connection. Contact IT for help.')); ?></p>
	<?php endif; ?>
</section>
