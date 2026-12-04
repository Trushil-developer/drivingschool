// Checks how far the Meta WhatsApp setup has got, using the WHATSAPP_* values
// in .env, and says what's still left to do. Read-only (sends no messages)
// unless run with one of the setup flags below.
// Run with: node scripts/checkWhatsApp.js
// Connecting a new number, in order:
//   node scripts/checkWhatsApp.js --request-code [sms|voice]  (Meta texts/calls the number)
//   node scripts/checkWhatsApp.js --verify-code 123456        (the code you received)
//   node scripts/checkWhatsApp.js --register 482913           (any 6-digit PIN you choose)
import dotenv from 'dotenv';

dotenv.config();

const API_VERSION = process.env.WHATSAPP_API_VERSION || 'v23.0';
const GRAPH = `https://graph.facebook.com/${API_VERSION}`;
const {
  WHATSAPP_TOKEN: token,
  WHATSAPP_PHONE_NUMBER_ID: phoneId,
  WHATSAPP_WABA_ID: wabaId,
  WHATSAPP_APP_SECRET: appSecret,
  WHATSAPP_VERIFY_TOKEN: verifyToken,
} = process.env;

const ok = (msg) => console.log(`  ✔ ${msg}`);
const bad = (msg, todo) => console.log(`  ✘ ${msg}${todo ? `\n      → ${todo}` : ''}`);
const info = (msg) => console.log(`    ${msg}`);

async function graph(path, accessToken = token) {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`${GRAPH}${path}${sep}access_token=${encodeURIComponent(accessToken)}`);
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(json.error?.message || `HTTP ${res.status}`);
  return json;
}

async function post(path, body) {
  const res = await fetch(`${GRAPH}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { json, error: json.error ? (json.error.error_user_msg || json.error.message) : (!res.ok ? `HTTP ${res.status}` : null) };
}

// Proves we own the number: Meta sends a 6-digit code to it by SMS or call.
// The number must not be in use on the WhatsApp / WhatsApp Business phone app.
async function requestCode(method = 'sms') {
  const code_method = method.toLowerCase() === 'voice' ? 'VOICE' : 'SMS';
  const { error } = await post(`/${phoneId}/request_code`, { code_method, language: 'en_US' });
  if (error) {
    console.log(`\n✘ Could not send the code: ${error}`);
    console.log('  If the number is still active on the WhatsApp or WhatsApp Business app on a phone,');
    console.log('  delete that account first (app → Settings → Account → Delete account), then retry.');
    console.log('  Too many attempts? Wait a few hours, or try: --request-code voice\n');
  } else {
    console.log(`\n✔ Code sent by ${code_method} to the number. When it arrives, run:`);
    console.log('  node scripts/checkWhatsApp.js --verify-code 123456   (with the real code)\n');
  }
}

async function verifyCode(code) {
  if (!/^\d{6}$/.test(String(code || '').replace(/\D/g, ''))) {
    console.log('Usage: node scripts/checkWhatsApp.js --verify-code 123456   (the code Meta sent)');
    process.exit(1);
  }
  const { error } = await post(`/${phoneId}/verify_code`, { code: String(code).replace(/\D/g, '') });
  if (error) console.log(`\n✘ Verification failed: ${error}\n  Check the code, or request a new one with --request-code\n`);
  else console.log('\n✔ Number verified. Next, pick any 6-digit PIN and run:\n  node scripts/checkWhatsApp.js --register 482913\n');
}

// A number shows "Offline" in WhatsApp Manager until it's registered for the
// Cloud API. The PIN becomes the number's two-step verification PIN — if
// someone already set one, use that PIN (or reset it in WhatsApp Manager →
// Phone numbers → Settings → Two-step verification).
async function register(pin) {
  if (!/^\d{6}$/.test(pin || '')) {
    console.log('Usage: node scripts/checkWhatsApp.js --register 123456   (any 6-digit PIN — note it down)');
    process.exit(1);
  }
  const res = await fetch(`${GRAPH}/${phoneId}/register`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
  });
  const json = await res.json().catch(() => ({}));
  if (json.success) {
    console.log(`\n✔ Number registered. Keep this PIN safe: ${pin}`);
    // Link the app to the WhatsApp account so webhook events reach us.
    const sub = await post(`/${wabaId}/subscribed_apps`, {});
    console.log(sub.error ? `✘ App subscription failed: ${sub.error}` : '✔ App subscribed to this WhatsApp account');
    console.log('  Re-run without flags to confirm it now shows CONNECTED.\n');
  } else {
    console.log(`\n✘ Register failed: ${json.error?.error_user_msg || json.error?.message || `HTTP ${res.status}`}`);
    console.log('  If it mentions a PIN mismatch, someone already set a PIN — use that one, or reset it in');
    console.log('  WhatsApp Manager → Phone numbers → (the number) → Settings → Two-step verification.\n');
  }
}

async function main() {
  const arg = (flag) => { const i = process.argv.indexOf(flag); return i === -1 ? undefined : (process.argv[i + 1] ?? ''); };
  if (arg('--request-code') !== undefined) return requestCode(arg('--request-code') || 'sms');
  if (arg('--verify-code') !== undefined) return verifyCode(arg('--verify-code'));
  if (arg('--register') !== undefined) return register(arg('--register'));

  console.log('\n1. Values in .env');
  const vars = { WHATSAPP_TOKEN: token, WHATSAPP_PHONE_NUMBER_ID: phoneId, WHATSAPP_WABA_ID: wabaId, WHATSAPP_APP_SECRET: appSecret, WHATSAPP_VERIFY_TOKEN: verifyToken };
  for (const [k, v] of Object.entries(vars)) v ? ok(k) : bad(`${k} is empty`, `add it to .env`);
  if (!token) return console.log('\nCannot check anything else without WHATSAPP_TOKEN.\n');

  console.log('\n2. Access token');
  let appId = null;
  try {
    const { data } = await graph(`/debug_token?input_token=${encodeURIComponent(token)}`);
    appId = data.app_id;
    if (!data.is_valid) bad('Token is not valid', 'generate a new one: Business Settings → System users → Generate token');
    else ok(`Valid, belongs to app "${data.application}" (app id ${data.app_id})`);
    if (data.expires_at === 0) ok('Never expires (permanent system-user token)');
    else bad(`Expires ${new Date(data.expires_at * 1000).toLocaleString()}`,
      'this is a temporary token — make a permanent one: Business Settings → System users → Generate token, expiry "Never"');
    for (const scope of ['whatsapp_business_messaging', 'whatsapp_business_management']) {
      (data.scopes || []).includes(scope) ? ok(`Permission ${scope}`) : bad(`Missing permission ${scope}`, 'regenerate the token with this permission ticked');
    }
  } catch (err) {
    bad(`Token check failed: ${err.message}`, 'the token is wrong or revoked — generate a new one');
    return;
  }

  console.log('\n3. WhatsApp Business Account (WHATSAPP_WABA_ID)');
  let numbers = [];
  try {
    const waba = await graph(`/${wabaId}?fields=name,account_review_status,currency`);
    ok(`"${waba.name}" — review status: ${waba.account_review_status || 'unknown'}`);
    if (waba.account_review_status && waba.account_review_status !== 'APPROVED') {
      bad('Account not approved yet', 'check WhatsApp Manager for a pending review or action needed');
    }
    const r = await graph(`/${wabaId}/phone_numbers?fields=display_phone_number,verified_name,name_status,code_verification_status,quality_rating,messaging_limit_tier,status`);
    numbers = r.data || [];
    info(`Phone numbers on this account: ${numbers.length}`);
    for (const n of numbers) {
      info(`- ${n.display_phone_number} "${n.verified_name}" id=${n.id}${n.id === phoneId ? '  ← the one in .env' : ''}`);
      info(`    status=${n.status}, name=${n.name_status}, verified=${n.code_verification_status}, quality=${n.quality_rating}, daily limit=${n.messaging_limit_tier || 'n/a'}`);
    }
  } catch (err) {
    bad(`Cannot read the account: ${err.message}`,
      'WHATSAPP_WABA_ID is wrong, or the system user is not assigned this WhatsApp account (Business Settings → System users → Assign assets)');
  }

  console.log('\n4. Sending phone number (WHATSAPP_PHONE_NUMBER_ID)');
  const mine = numbers.find(n => n.id === phoneId);
  if (!mine) {
    bad('The phone number id in .env is not on this WhatsApp account',
      'copy the right "Phone number ID" from developers.facebook.com → your app → WhatsApp → API Setup (pick your real number in "From")');
  } else {
    /^\+?1 555/.test(mine.display_phone_number)
      ? bad(`${mine.display_phone_number} is Meta's free TEST number`, 'add your real number: WhatsApp → API Setup → Add phone number, then use its id')
      : ok(`${mine.display_phone_number} is a real number`);
    mine.code_verification_status === 'VERIFIED' ? ok('Number verified') : bad(`Number verification: ${mine.code_verification_status}`, 'run: node scripts/checkWhatsApp.js --request-code   then --verify-code <code>');
    mine.status === 'CONNECTED' ? ok('Number connected') : bad(`Number status: ${mine.status}`,
      'after the number is verified, run: node scripts/checkWhatsApp.js --register <any 6-digit PIN>');
    ['APPROVED', 'AVAILABLE_WITHOUT_REVIEW'].includes(mine.name_status) ? ok(`Display name "${mine.verified_name}" approved`) : bad(`Display name status: ${mine.name_status}`, 'wait for Meta to approve the display name, or fix it in WhatsApp Manager');
    if (mine.messaging_limit_tier === 'TIER_250' || mine.messaging_limit_tier === 'TIER_50') {
      info(`Can message ${mine.messaging_limit_tier.replace('TIER_', '')} new people per day — complete Business Verification to raise this.`);
    }
  }

  console.log('\n5. Templates');
  try {
    const r = await graph(`/${wabaId}/message_templates?fields=name,status,language&limit=100`);
    const list = r.data || [];
    ok(`${list.length} template(s): ${list.map(t => `${t.name} (${t.status})`).join(', ') || 'none yet'}`);
  } catch (err) {
    bad(`Cannot read templates: ${err.message}`, 'the token needs whatsapp_business_management');
  }

  console.log('\n6. App connected to this WhatsApp account (needed for webhooks)');
  try {
    const r = await graph(`/${wabaId}/subscribed_apps`);
    const apps = (r.data || []).map(a => a.whatsapp_business_api_data || a);
    apps.length ? ok(`Subscribed app(s): ${apps.map(a => `${a.name} (${a.id})`).join(', ')}`)
      : bad('No app subscribed', 'happens automatically once the webhook is set up in the app (step 7); or ask me to subscribe it via the API');
  } catch (err) {
    bad(`Cannot check: ${err.message}`);
  }

  console.log('\n7. App secret and webhook (WHATSAPP_APP_SECRET)');
  if (!appId || !appSecret) {
    bad('Skipped — need the app id (from the token) and WHATSAPP_APP_SECRET');
  } else {
    try {
      const r = await graph(`/${appId}/subscriptions`, `${appId}|${appSecret}`);
      ok('App secret is correct');
      const wa = (r.data || []).find(s => s.object === 'whatsapp_business_account');
      if (!wa) {
        bad('No WhatsApp webhook set yet',
          'after deploying: developers.facebook.com → app → WhatsApp → Configuration → Webhook → Edit → https://www.dwarkeshdrivingschool.com/api/whatsapp/webhook');
      } else {
        info(`Callback URL: ${wa.callback_url}`);
        wa.callback_url === 'https://www.dwarkeshdrivingschool.com/api/whatsapp/webhook'
          ? ok('Webhook points at our server')
          : bad('Webhook points somewhere else (maybe the old developer\'s server)', 'change it to https://www.dwarkeshdrivingschool.com/api/whatsapp/webhook');
        const fields = (wa.fields || []).map(f => f.name);
        fields.includes('messages') ? ok('Subscribed to "messages"') : bad('Not subscribed to "messages"', 'Configuration → Webhook fields → Manage → subscribe "messages"');
        wa.active ? ok('Webhook active') : bad('Webhook inactive');
      }
    } catch (err) {
      bad(`App secret check failed: ${err.message}`, 'copy App secret again: app → App settings → Basic → App secret → Show');
    }
  }

  console.log('\nNot checkable from here — look in the Meta screens:');
  info('• App Mode is "Live" (top of the app dashboard on developers.facebook.com)');
  info('• A payment method is added (WhatsApp Manager → Settings → Payment methods)');
  info('• Business Verification (Business Settings → Security Centre)\n');
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
