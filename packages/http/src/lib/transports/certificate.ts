import { readFile } from 'node:fs/promises';
import { createSecureContext } from 'node:tls';

import type { Logger } from '@tessellation/core';

import type { HttpSettings } from '../config.js';

export interface CertificateFiles {
  readonly certFile: string;
  readonly keyFile: string;
  readonly passphrase: string | undefined;
  readonly reloadInterval: number;
}

export interface Certificate {
  readonly cert: string;
  readonly key: string;
  readonly passphrase: string | undefined;
}

export function certificateFiles(
  tls: HttpSettings['tls'],
): CertificateFiles | undefined {
  if (tls === undefined) {
    return undefined;
  }
  const { certFile, keyFile, passphrase, reloadInterval } = tls;
  if (certFile === undefined || keyFile === undefined) {
    throw new Error('http.tls needs both certFile and keyFile.');
  }
  return {
    certFile,
    keyFile,
    passphrase: passphrase?.reveal(),
    reloadInterval,
  };
}

export async function readCertificate({
  certFile,
  keyFile,
  passphrase,
}: CertificateFiles): Promise<Certificate> {
  try {
    const [cert, key] = await Promise.all([
      readFilled(certFile),
      readFilled(keyFile),
    ]);
    const certificate = { cert, key, passphrase };
    createSecureContext(certificate);
    return certificate;
  } catch (error) {
    throw new Error(
      `Could not load the certificate in ${certFile} with the key in ${keyFile}.`,
      { cause: error },
    );
  }
}

async function readFilled(file: string): Promise<string> {
  const text = await readFile(file, 'utf8');
  if (text === '') {
    throw new Error(`${file} is empty.`);
  }
  return text;
}

interface Watched {
  readonly files: CertificateFiles;
  readonly current: Certificate;
  readonly log: Logger;
  readonly replace: (certificate: Certificate) => void;
}

export function watchCertificate({
  files,
  current,
  log,
  replace,
}: Watched): () => void {
  if (files.reloadInterval === 0) {
    return () => undefined;
  }
  let used = current;
  const check = async (): Promise<void> => {
    try {
      const found = await readCertificate(files);
      if (found.cert !== used.cert || found.key !== used.key) {
        replace(found);
        used = found;
        log.info('TLS certificate replaced', { file: files.certFile });
      }
    } catch (error) {
      log.warn('Could not reload the TLS certificate; keeping the last one', {
        err: error,
      });
    }
  };
  const timer = setInterval(() => void check(), files.reloadInterval);
  timer.unref();
  return () => clearInterval(timer);
}
