-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "reminderSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "cart" JSONB;
