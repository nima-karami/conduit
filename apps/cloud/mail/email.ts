import { reportFault } from '../fault';
import type { Mailer } from '../identity/accounts';

type Transport = {
  sendMail(message: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
};
const nodemailer: { createTransport(url: string): Transport } = require('nodemailer');
export function createMailer(smtpUrl: string, from: string): Mailer {
  const transport = nodemailer.createTransport(smtpUrl);
  return async (to, subject, text) => {
    await transport.sendMail({ from, to, subject, text });
  };
}
export function sendEmail(mailer: Mailer, to: string, subject: string, text: string) {
  void Promise.resolve()
    .then(() => mailer(to, subject, text))
    .catch((error) => reportFault('mail', error));
}
