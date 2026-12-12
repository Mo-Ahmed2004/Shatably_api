-- Phase 0 — Foundations
-- Generated with `prisma migrate diff`, then hand-edited (see docs/implementations/phases/phase-0-foundations.md §3.3)
-- so that existing data is converted instead of dropped.

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('NEW_APPLICATION', 'APPLICATION_STATUS', 'NEW_INVITATION', 'INVITATION_STATUS', 'MILESTONE_STATUS', 'PAYMENT_STATUS', 'DOC_STATUS', 'NEW_REVIEW', 'NEW_MESSAGE', 'ACCOUNT_STATUS', 'POST_STATUS');

-- CreateEnum
CREATE TYPE "AdminRole" AS ENUM ('SUPER_ADMIN', 'MODERATOR');

-- AlterEnum
ALTER TYPE "MilestoneStatus" ADD VALUE 'COMPLETED';

-- DropForeignKey
ALTER TABLE "teams" DROP CONSTRAINT "teams_team_id_fkey";

-- DropForeignKey
ALTER TABLE "teams" DROP CONSTRAINT "teams_leader_id_fkey";

-- DropForeignKey
ALTER TABLE "team_members" DROP CONSTRAINT "team_members_team_id_fkey";

-- DropForeignKey
ALTER TABLE "team_members" DROP CONSTRAINT "team_members_worker_id_fkey";

-- DropForeignKey
ALTER TABLE "invitation_applications" DROP CONSTRAINT "invitation_applications_inv_id_fkey";

-- DropForeignKey
ALTER TABLE "invitation_applications" DROP CONSTRAINT "invitation_applications_app_id_fkey";

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable (hand-edited (a)): Admin.role String -> AdminRole, converting existing values instead of drop + add
ALTER TABLE "admins"
  ALTER COLUMN "role" TYPE "AdminRole"
  USING (CASE WHEN UPPER(REPLACE("role", '-', '_')) = 'SUPER_ADMIN' THEN 'SUPER_ADMIN' ELSE 'MODERATOR' END)::"AdminRole",
  ALTER COLUMN "role" SET DEFAULT 'MODERATOR';

-- AlterTable (hand-edited (b)): JobPostTrade.type String -> trade_types, converting in place
-- (rows with values that are not a trade_types member must be fixed before applying)
ALTER TABLE "job_post_trades" ALTER COLUMN "type" TYPE "trade_types" USING UPPER("type")::"trade_types";

-- AlterTable
ALTER TABLE "contracts" ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- (hand-edited (c)): recipient_id is NOT NULL and existing notifications have no owner.
-- No feature creates notifications yet, so clear them before adding the column.
DELETE FROM "notifications";

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "link" TEXT,
ADD COLUMN     "recipient_id" UUID NOT NULL,
ADD COLUMN     "type" "NotificationType" NOT NULL;

-- DropTable
DROP TABLE "teams";

-- DropTable
DROP TABLE "team_members";

-- DropTable
DROP TABLE "invitation_applications";

-- CreateIndex
CREATE INDEX "job_posts_status_created_at_idx" ON "job_posts"("status", "created_at");

-- CreateIndex
CREATE INDEX "job_applications_provider_id_idx" ON "job_applications"("provider_id");

-- CreateIndex
CREATE INDEX "notifications_recipient_id_status_idx" ON "notifications"("recipient_id", "status");

-- CreateIndex
CREATE INDEX "messages_chat_id_sent_at_idx" ON "messages"("chat_id", "sent_at");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "users"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;
