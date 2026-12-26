/**
 * The Host-for-Client Remote descriptor for the mailbox panel.
 *
 * Endpoints must mirror the Host's `MAIL_REMOTE_METHODS` one for one, under the
 * `ecpanMail` wire namespace; `scripts/check.mjs` compares both sides of the
 * built artifacts so the two cannot drift apart silently.
 */

import { z } from 'zod';
import { createMailRemoteInfo } from './remote-info.mjs';

export const MAIL_REMOTE_PACKAGE = '@tigaly/dsh-ecpan-mail';
export const MAIL_REMOTE_NAMESPACE = 'ecpanMail';

const CONFIG = () => z.object({
  configured: z.boolean(),
  email: z.string(),
  password: z.string(),
  host: z.string(),
  port: z.number(),
  secure: z.boolean(),
  smtpHost: z.string(),
  smtpPort: z.number(),
  smtpSecure: z.boolean(),
});

const CONFIG_PATCH = () => z.object({
  email: z.string(),
  password: z.string(),
  host: z.string(),
  port: z.number(),
  secure: z.boolean(),
  smtpHost: z.string(),
  smtpPort: z.number(),
  smtpSecure: z.boolean(),
}).partial();

const STATUS = () => z.object({
  configured: z.boolean(),
  account: CONFIG(),
  connection: z.union([z.literal('connected'), z.literal('idle')]),
  backend: z.string(),
});

const PROBE = () => z.object({
  ok: z.boolean(),
  folders: z.number(),
});

function codec(create, { description, jsonSchema, jsonSchemaError } = {}) {
  return {
    mode: 'strict',
    typeSymbol: `${MAIL_REMOTE_PACKAGE}#remote`,
    create,
    ...(description === undefined ? {} : { description }),
    ...(jsonSchema === undefined ? {} : { jsonSchema }),
    ...(jsonSchemaError === undefined ? {} : { jsonSchemaError }),
  };
}

function parameter(name, description, create, projection) {
  return {
    name,
    description,
    source: 'json',
    codec: codec(create, projection),
    strictCodec: codec(create, projection),
  };
}

const opaqueSchema = 'typert tool schema: this value is a plain JSON object whose fields the panel reads directly';

export const MAIL_REMOTE = createMailRemoteInfo({
  package: MAIL_REMOTE_PACKAGE,
  methods: {
    [`${MAIL_REMOTE_NAMESPACE}/get`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'The saved mailbox settings, always masked: the address as li***@domain and the authorization code as ****.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(CONFIG, { description: 'Masked mailbox settings.', jsonSchemaError: opaqueSchema }),
    },
    [`${MAIL_REMOTE_NAMESPACE}/save`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'Merge a configuration patch into the saved mailbox settings and return the masked result. An omitted password keeps the saved authorization code.',
      invocation: { kind: 'direct' },
      parameters: [parameter('patch', 'Settings to save; every field is optional.', CONFIG_PATCH, { jsonSchemaError: opaqueSchema })],
      result: codec(CONFIG, { description: 'Masked mailbox settings after saving.', jsonSchemaError: opaqueSchema }),
    },
    [`${MAIL_REMOTE_NAMESPACE}/clear`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'Forget the mailbox settings and close the IMAP connection.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(CONFIG, { description: 'The unconfigured (masked) state.', jsonSchemaError: opaqueSchema }),
    },
    [`${MAIL_REMOTE_NAMESPACE}/status`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'Read-only diagnostics: configured state, masked settings, connection state and storage backend.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(STATUS, { description: 'Panel diagnostics.', jsonSchemaError: opaqueSchema }),
    },
    [`${MAIL_REMOTE_NAMESPACE}/probe`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'Connect with the saved settings and count the folders that are visible.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(PROBE, { description: 'Connection probe result.', jsonSchemaError: opaqueSchema }),
    },
  },
}, z);
