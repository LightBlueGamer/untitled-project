const pushStatus = document.querySelector('#pushStatus');
const pushEnable = document.querySelector('#pushEnable');
const pushDisable = document.querySelector('#pushDisable');
let pushReady = null;
let pushEnabling = false;

function pushSupported() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function decodePushKey(key) {
  const bytes = atob(key.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(key.length / 4) * 4, '='));
  return Uint8Array.from(bytes, character => character.charCodeAt(0));
}

async function updatePushControls() {
  pushReady = null;
  pushEnable.classList.add('hidden');
  pushDisable.classList.add('hidden');
  if (!pushSupported()) {
    pushStatus.textContent = 'Device notifications are unavailable in this browser or outside a secure connection.';
    return;
  }
  try {
    const config = await window.notificationCenter.request('/push');
    if (!config.publicKey) { pushStatus.textContent = 'Device notifications are not configured on the server.'; return; }
    if (!Array.isArray(config.endpoints)) throw new Error('Invalid device notification response.');
    const registration = await navigator.serviceWorker.register('/notification-worker.js', { scope: '/' });
    const subscription = await registration.pushManager.getSubscription();
    const enabled = Boolean(subscription && config.endpoints.includes(subscription.endpoint));
    const key = decodePushKey(config.publicKey);
    const oldKey = subscription?.options.applicationServerKey;
    const mismatched = oldKey && (key.length !== oldKey.byteLength ||
      !key.every((value, index) => value === new Uint8Array(oldKey)[index]));
    pushReady = { registration, subscription, key, enabled, mismatched };
    pushStatus.textContent = Notification.permission === 'denied' ? 'Notifications are blocked in your browser settings.' :
      mismatched ? 'This browser has an older subscription. Disable it before enabling notifications again.' :
        enabled ? 'Device notifications are enabled for this account on this browser.' : 'Device notifications are off on this browser.';
    pushEnable.classList.toggle('hidden', Boolean(enabled || mismatched) || Notification.permission === 'denied');
    pushDisable.classList.toggle('hidden', !enabled && !mismatched);
  } catch (error) {
    pushStatus.textContent = `Could not check device notifications. ${error.message}`;
  }
}

async function enableDeviceNotifications() {
  if (pushEnabling) throw new Error('Device notification setup is already in progress.');
  pushEnabling = true;
  pushEnable.disabled = true;
  let created = null;
  try {
    if (!pushReady) throw new Error(`${pushStatus.textContent} If setup is still loading, use the enable button when it appears.`);
    if (Notification.permission === 'denied') throw new Error('Notifications are blocked in your browser settings.');
    if (pushReady.mismatched) throw new Error('This browser has an older subscription. Disable it before enabling notifications again.');
    if (pushReady.enabled) return;
    const { registration, key } = pushReady;
    let subscription = pushReady.subscription;
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      created = subscription;
    }
    await window.notificationCenter.request('/push/subscribe', subscription.toJSON());
    created = null;
    await updatePushControls();
  } catch (error) {
    if (created) {
      try { await created.unsubscribe(); } catch (cleanupError) { console.error('Could not remove incomplete push subscription:', cleanupError); }
    }
    pushStatus.textContent = `Could not enable device notifications. ${error.message}`;
    throw error;
  } finally {
    pushEnabling = false;
    pushEnable.disabled = false;
  }
}

window.deviceNotifications = { enable: enableDeviceNotifications };
pushEnable.addEventListener('click', () => enableDeviceNotifications().catch(() => {}));
pushDisable.addEventListener('click', async () => {
  pushDisable.disabled = true;
  try {
    const registration = await navigator.serviceWorker.getRegistration('/');
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) throw new Error('This device no longer has a push subscription. Refresh this page.');
    await window.notificationCenter.request('/push/unsubscribe', { endpoint: subscription.endpoint });
    if (!await subscription.unsubscribe()) throw new Error('The browser could not remove this subscription.');
    await updatePushControls();
  } catch (error) { pushStatus.textContent = `Could not disable device notifications. ${error.message}`; }
  finally { pushDisable.disabled = false; }
});

void authReady.then(auth => {
  if (auth.user) void updatePushControls();
  else pushStatus.textContent = 'Sign in to manage device notifications.';
});
