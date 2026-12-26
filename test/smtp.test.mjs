/**
 * SMTP error mapping — real nodemailer against local mocks.
 *
 * The tool-level tests stub the sender and throw an already-mapped MailError,
 * which cannot catch a wrong branch in smtp.mjs's own mapError. These run the
 * real transport so ESOCKET / EDNS / TLS classification is exercised for real.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createSmtpSender, smtpHostFor } from '../src/mail/smtp.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('smtpHostFor 从邮箱地址推导 SMTP 服务器', () => {
  assert.equal(smtpHostFor('liwei@cmss.chinamobile.com'), 'smtp.cmss.chinamobile.com');
  assert.equal(smtpHostFor('a@b.org'), 'smtp.b.org');
  assert.equal(smtpHostFor('no-at-sign'), '');
  assert.equal(smtpHostFor('user@'), '');
});

test('错误码：连接被拒 → MAIL_CONNECT_FAILED（不是 TIMEOUT）', async () => {
  const srv = net.createServer();
  const port = await listen(srv);
  await new Promise((r) => srv.close(r));

  const sender = createSmtpSender({ host: '127.0.0.1', port, secure: true, user: 'a@b.com', password: 'x', connectTimeoutMs: 5000 });
  try {
    await assert.rejects(
      () => sender.send({ to: ['t@example.com'], text: 'x' }),
      (e) => e.code === 'MAIL_CONNECT_FAILED',
      'ECONNREFUSED must map to MAIL_CONNECT_FAILED',
    );
  } finally {
    sender.close();
  }
});

test('错误码：TLS 握手失败 → MAIL_TLS_FAILED（不是 TIMEOUT）', async () => {
  const srv = net.createServer((sock) => {
    sock.write('garbage\r\n');
    sock.end();
  });
  const port = await listen(srv);

  const sender = createSmtpSender({ host: '127.0.0.1', port, secure: true, user: 'a@b.com', password: 'x', connectTimeoutMs: 5000 });
  try {
    await assert.rejects(
      () => sender.send({ to: ['t@example.com'], text: 'x' }),
      (e) => e.code === 'MAIL_TLS_FAILED',
      'TLS handshake failure must map to MAIL_TLS_FAILED',
    );
  } finally {
    sender.close();
    srv.closeAllConnections?.();
    srv.close();
    srv.unref?.();
  }
});
