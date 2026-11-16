const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const settings = require('../config/settings');

function encryptionKey() {
  if (!settings.invitation.encryptionKey) throw new Error('COMMUNITY_INVITATION_ENCRYPTION_KEY is required');
  return createHash('sha256').update(settings.invitation.encryptionKey).digest();
}

function encryptInvitationToken(token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.');
}

function decryptInvitationToken(value) {
  const [iv, tag, encrypted, extra] = String(value ?? '').split('.');
  if (!iv || !tag || !encrypted || extra) throw new Error('Stored invitation token is invalid');
  const decodeCanonical = (part) => {
    const decoded = Buffer.from(part, 'base64url');
    if (decoded.toString('base64url') !== part) throw new Error('Stored invitation token is invalid');
    return decoded;
  };
  const decodedIv = decodeCanonical(iv);
  const decodedTag = decodeCanonical(tag);
  const decodedToken = decodeCanonical(encrypted);
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), decodedIv);
  decipher.setAuthTag(decodedTag);
  return Buffer.concat([decipher.update(decodedToken), decipher.final()]).toString('utf8');
}

module.exports = { encryptInvitationToken, decryptInvitationToken };
