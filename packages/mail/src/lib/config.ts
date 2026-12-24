import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /** Where messages go: `smtp`, or `log` to write them to the log instead, in development. */
  transport: settings.oneOf(['smtp', 'log']).default('smtp'),
  /** Sender of messages that name none, such as `Shop <hello@shop.example>`. */
  from: settings.string(/@/, 'an email address'),
  /** SMTP server, such as `smtp://user:pass@smtp.example.com:587`; `smtps://` means `tls: implicit`. */
  url: settings.secret(/^smtps?:\/\/\S+$/, 'an smtp:// or smtps:// URL'),
  /** Server host, when not given in `url`. */
  host: settings.string(/\S/, 'a host name'),
  /** Server port, when not given in `url`. Defaults to 587, or 465 with `tls: implicit`. */
  port: settings.integer(1, 65_535),
  /** User name, when not given in `url`. */
  username: settings.string(/\S/, 'a user name'),
  /** Password, when not given in `url`; read it from a file with `${file:...}`. */
  password: settings.secret(),
  /** `starttls` encrypts before anything is sent, or fails; `implicit` encrypts from the start; `off` sends in the clear, for a server on the same machine. */
  tls: settings.oneOf(['starttls', 'implicit', 'off']),
  /** Connections to keep open to the server. */
  maxConnections: settings.integer(1, 100).default(5),
  /** Give up connecting, or waiting for the server, after this long. */
  timeout: settings.duration().default('30s'),
};

/** Settings under the `mail` config section. */
export type MailSettings = settings.Settings<typeof shape>;

/** The `mail` config section. Overrides the settings passed to `provideMail()`. */
export const MailConfig = defineConfig('mail', shape, {
  registeredBy: 'provideMail()',
});
