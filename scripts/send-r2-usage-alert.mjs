import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const nodemailer = require('nodemailer');
const user = process.env.BREVO_SMTP_LOGIN?.trim();
const pass = process.env.BREVO_SMTP_KEY?.trim();
const sender = process.env.MEMEIFY_MAIL_FROM?.trim();
const input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
if (!user || !pass || !sender || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 4000) {
  throw new Error('R2 alert settings or message are incomplete.');
}

const transport = nodemailer.createTransport({
  host: 'smtp-relay.brevo.com',
  port: 587,
  secure: false,
  requireTLS: true,
  auth: { user, pass },
  connectionTimeout: 8000,
  greetingTimeout: 8000,
  socketTimeout: 12000,
});
try {
  const result = await transport.sendMail({
    from: { name: 'Memeify', address: sender },
    to: sender,
    subject: input.test === true ? 'Memeify R2 test alert' : 'Memeify R2 usage alert',
    text: input.text,
  });
  if (result.accepted.length !== 1) throw new Error('Brevo did not accept the recipient.');
  console.log('Brevo accepted the R2 alert email.');
} catch (error) {
  const status = Number.isInteger(error.responseCode) ? ' (SMTP ' + error.responseCode + ')' : '';
  console.error('Brevo did not accept the R2 alert email' + status + '.');
  process.exitCode = 1;
} finally {
  transport.close();
}
