import { CopyButton, Eyebrow, Note, Tag, ValueField } from "@/ui";
import { isPublicKey } from "../../../../../../sealed-server/publicKey.js";

export function EncryptedTag({ publicKey }: { publicKey?: string }) {
  return isPublicKey(publicKey) ? <Tag tone="success">Encrypted</Tag> : null;
}

export function EncryptionPanel({ publicKey }: { publicKey: string }) {
  return (
    <section className="flex flex-col gap-(--space-8) rounded-xl border border-border bg-surface px-4 py-3">
      <Eyebrow>Encryption</Eyebrow>
      {isPublicKey(publicKey) ? (
        <>
          <p className="text-body-medium">
            Regent encrypts requests to this endpoint, and your server encrypts its replies. Regent
            doesn&apos;t save their content.
          </p>
          <p className="text-body-medium text-text-muted">
            The host still sees the web address, the headers with the API key, and the time and size
            of each request.
          </p>
        </>
      ) : (
        <Note tone="danger">
          The saved public key isn&apos;t valid, so requests to this endpoint fail. Edit the
          endpoint and paste the key again.
        </Note>
      )}
      <div className="flex flex-col gap-(--space-4)">
        <span className="text-body-small text-text-muted">Public key</span>
        <ValueField buttons={<CopyButton size="xs" value={publicKey} label="Copy public key" />}>
          {publicKey}
        </ValueField>
      </div>
    </section>
  );
}
