-- Existing users who were enabled during signup no longer need 2FA unless they are admins.
UPDATE "User"
SET "twoFactorEnabled" = ("role" = 'admin')
WHERE "twoFactorEnabled" IS DISTINCT FROM ("role" = 'admin');
