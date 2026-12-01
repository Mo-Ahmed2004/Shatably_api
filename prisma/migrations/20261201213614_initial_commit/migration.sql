-- CreateEnum
CREATE TYPE "JobPostStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'BANNED');

-- CreateEnum
CREATE TYPE "ApplicationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "InvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED');

-- CreateEnum
CREATE TYPE "ContractStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "MilestoneStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'SUBMITTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('UNPAID', 'PENDING_VERIFICATION', 'COMPLETED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PUBLISHED', 'UNPUBLISHED');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('UNREAD', 'READ');

-- CreateEnum
CREATE TYPE "trade_types" AS ENUM ('PLUMBING', 'ELECTRICAL', 'PAINTING', 'CARPENTRY', 'TILING', 'MARBLE_GRANITE', 'PLASTERING', 'GYPSUM_BOARD', 'ALUMETAL', 'HVAC', 'FLOORING', 'GLASS_MIRRORS', 'IRONWORK', 'INTERIOR_DESIGN', 'LANDSCAPING', 'SMART_HOME');

-- CreateTable
CREATE TABLE "users" (
    "u_id" UUID NOT NULL,
    "fname" TEXT NOT NULL,
    "lname" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone_num" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "area" TEXT,
    "street" TEXT,
    "account_status" TEXT NOT NULL,
    "preferred_lang" TEXT,

    CONSTRAINT "users_pkey" PRIMARY KEY ("u_id")
);

-- CreateTable
CREATE TABLE "admins" (
    "u_id" UUID NOT NULL,
    "role" TEXT NOT NULL,

    CONSTRAINT "admins_pkey" PRIMARY KEY ("u_id")
);

-- CreateTable
CREATE TABLE "clients" (
    "u_id" UUID NOT NULL,

    CONSTRAINT "clients_pkey" PRIMARY KEY ("u_id")
);

-- CreateTable
CREATE TABLE "providers" (
    "u_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "doc_status" TEXT NOT NULL,
    "avg_rating" DECIMAL(3,2),
    "verified_by_admin_id" UUID,
    "verified_at" TIMESTAMP(3),

    CONSTRAINT "providers_pkey" PRIMARY KEY ("u_id")
);

-- CreateTable
CREATE TABLE "provider_verification_docs" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "file_url" TEXT NOT NULL,
    "uploaded_at" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_verification_docs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_trades" (
    "provider_id" UUID NOT NULL,
    "trade" "trade_types" NOT NULL,

    CONSTRAINT "provider_trades_pkey" PRIMARY KEY ("provider_id","trade")
);

-- CreateTable
CREATE TABLE "contracting_companies" (
    "provider_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "rep_title" TEXT,
    "found_at" DATE,

    CONSTRAINT "contracting_companies_pkey" PRIMARY KEY ("provider_id")
);

-- CreateTable
CREATE TABLE "workers" (
    "provider_id" UUID NOT NULL,
    "hourly_rate" DECIMAL(10,2) NOT NULL,
    "availability" TEXT,
    "experience" TEXT,

    CONSTRAINT "workers_pkey" PRIMARY KEY ("provider_id")
);

-- CreateTable
CREATE TABLE "teams" (
    "team_id" UUID NOT NULL,
    "leader_id" UUID NOT NULL,
    "availability" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teams_pkey" PRIMARY KEY ("team_id")
);

-- CreateTable
CREATE TABLE "team_members" (
    "team_id" UUID NOT NULL,
    "worker_id" UUID NOT NULL,
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_members_pkey" PRIMARY KEY ("worker_id")
);

-- CreateTable
CREATE TABLE "job_posts" (
    "post_id" UUID NOT NULL,
    "posted_by" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "property_type" TEXT NOT NULL,
    "property_space" TEXT,
    "location" TEXT NOT NULL,
    "budget" DECIMAL(12,2),
    "status" "JobPostStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_posts_pkey" PRIMARY KEY ("post_id")
);

-- CreateTable
CREATE TABLE "job_post_trades" (
    "post_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "job_post_trades_pkey" PRIMARY KEY ("post_id","type")
);

-- CreateTable
CREATE TABLE "job_post_photos" (
    "id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "photo_url" TEXT NOT NULL,

    CONSTRAINT "job_post_photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_applications" (
    "app_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "noti_id" UUID,
    "bid" DECIMAL(12,2) NOT NULL,
    "message" TEXT,
    "start_date" DATE NOT NULL,
    "duration" TEXT NOT NULL,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "job_applications_pkey" PRIMARY KEY ("app_id")
);

-- CreateTable
CREATE TABLE "job_invitations" (
    "inv_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "noti_id" UUID,
    "message" TEXT,
    "status" "InvitationStatus" NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "job_invitations_pkey" PRIMARY KEY ("inv_id")
);

-- CreateTable
CREATE TABLE "invitation_applications" (
    "inv_id" UUID NOT NULL,
    "app_id" UUID NOT NULL,

    CONSTRAINT "invitation_applications_pkey" PRIMARY KEY ("inv_id")
);

-- CreateTable
CREATE TABLE "contracts" (
    "c_id" UUID NOT NULL,
    "app_id" UUID NOT NULL,
    "status" "ContractStatus" NOT NULL DEFAULT 'ACTIVE',

    CONSTRAINT "contracts_pkey" PRIMARY KEY ("c_id")
);

-- CreateTable
CREATE TABLE "milestones" (
    "m_id" UUID NOT NULL,
    "app_id" UUID NOT NULL,
    "noti_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "due_date" DATE NOT NULL,
    "status" "MilestoneStatus" NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "milestones_pkey" PRIMARY KEY ("m_id")
);

-- CreateTable
CREATE TABLE "payments" (
    "p_id" UUID NOT NULL,
    "milestone_id" UUID NOT NULL,
    "noti_id" UUID,
    "fee_percent" DECIMAL(5,2) NOT NULL,
    "verification_img" TEXT,
    "approved_by_admin_id" UUID,
    "status" "PaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("p_id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "r_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "rating" INTEGER,
    "comment" TEXT,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PUBLISHED',
    "created_at" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("r_id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "notification_id" UUID NOT NULL,
    "message" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'UNREAD',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("notification_id")
);

-- CreateTable
CREATE TABLE "portfolio_items" (
    "pid" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,

    CONSTRAINT "portfolio_items_pkey" PRIMARY KEY ("pid")
);

-- CreateTable
CREATE TABLE "portfolio_item_images" (
    "id" UUID NOT NULL,
    "pid" UUID NOT NULL,
    "image_url" TEXT NOT NULL,

    CONSTRAINT "portfolio_item_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_portfolio" (
    "contract_id" UUID NOT NULL,
    "pid" UUID NOT NULL,

    CONSTRAINT "contract_portfolio_pkey" PRIMARY KEY ("contract_id")
);

-- CreateTable
CREATE TABLE "chats" (
    "chat_id" UUID NOT NULL,
    "client_id" UUID,
    "provider_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chats_pkey" PRIMARY KEY ("chat_id")
);

-- CreateTable
CREATE TABLE "messages" (
    "chat_id" UUID NOT NULL,
    "sender_id" UUID,
    "noti_id" UUID,
    "msg_id" UUID NOT NULL,
    "content" TEXT NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMP(3),

    CONSTRAINT "messages_pkey" PRIMARY KEY ("chat_id","msg_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_num_key" ON "users"("phone_num");

-- CreateIndex
CREATE UNIQUE INDEX "teams_leader_id_key" ON "teams"("leader_id");

-- CreateIndex
CREATE UNIQUE INDEX "job_applications_noti_id_key" ON "job_applications"("noti_id");

-- CreateIndex
CREATE UNIQUE INDEX "job_applications_post_id_provider_id_key" ON "job_applications"("post_id", "provider_id");

-- CreateIndex
CREATE UNIQUE INDEX "job_invitations_noti_id_key" ON "job_invitations"("noti_id");

-- CreateIndex
CREATE UNIQUE INDEX "job_invitations_post_id_provider_id_key" ON "job_invitations"("post_id", "provider_id");

-- CreateIndex
CREATE UNIQUE INDEX "invitation_applications_app_id_key" ON "invitation_applications"("app_id");

-- CreateIndex
CREATE UNIQUE INDEX "contracts_app_id_key" ON "contracts"("app_id");

-- CreateIndex
CREATE UNIQUE INDEX "milestones_noti_id_key" ON "milestones"("noti_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_milestone_id_key" ON "payments"("milestone_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_noti_id_key" ON "payments"("noti_id");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_contract_id_key" ON "reviews"("contract_id");

-- CreateIndex
CREATE UNIQUE INDEX "contract_portfolio_pid_key" ON "contract_portfolio"("pid");

-- CreateIndex
CREATE UNIQUE INDEX "chats_client_id_provider_id_key" ON "chats"("client_id", "provider_id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_noti_id_key" ON "messages"("noti_id");

-- AddForeignKey
ALTER TABLE "admins" ADD CONSTRAINT "admins_u_id_fkey" FOREIGN KEY ("u_id") REFERENCES "users"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clients" ADD CONSTRAINT "clients_u_id_fkey" FOREIGN KEY ("u_id") REFERENCES "users"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "providers" ADD CONSTRAINT "providers_u_id_fkey" FOREIGN KEY ("u_id") REFERENCES "users"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "providers" ADD CONSTRAINT "providers_verified_by_admin_id_fkey" FOREIGN KEY ("verified_by_admin_id") REFERENCES "admins"("u_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_verification_docs" ADD CONSTRAINT "provider_verification_docs_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_trades" ADD CONSTRAINT "provider_trades_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracting_companies" ADD CONSTRAINT "contracting_companies_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workers" ADD CONSTRAINT "workers_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "providers"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_leader_id_fkey" FOREIGN KEY ("leader_id") REFERENCES "workers"("provider_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("team_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("provider_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_posts" ADD CONSTRAINT "job_posts_posted_by_fkey" FOREIGN KEY ("posted_by") REFERENCES "clients"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_post_trades" ADD CONSTRAINT "job_post_trades_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "job_posts"("post_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_post_photos" ADD CONSTRAINT "job_post_photos_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "job_posts"("post_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "job_posts"("post_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_noti_id_fkey" FOREIGN KEY ("noti_id") REFERENCES "notifications"("notification_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_invitations" ADD CONSTRAINT "job_invitations_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "job_posts"("post_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_invitations" ADD CONSTRAINT "job_invitations_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("u_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_invitations" ADD CONSTRAINT "job_invitations_noti_id_fkey" FOREIGN KEY ("noti_id") REFERENCES "notifications"("notification_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitation_applications" ADD CONSTRAINT "invitation_applications_inv_id_fkey" FOREIGN KEY ("inv_id") REFERENCES "job_invitations"("inv_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitation_applications" ADD CONSTRAINT "invitation_applications_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "job_applications"("app_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "job_applications"("app_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "job_applications"("app_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_noti_id_fkey" FOREIGN KEY ("noti_id") REFERENCES "notifications"("notification_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_milestone_id_fkey" FOREIGN KEY ("milestone_id") REFERENCES "milestones"("m_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_noti_id_fkey" FOREIGN KEY ("noti_id") REFERENCES "notifications"("notification_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_approved_by_admin_id_fkey" FOREIGN KEY ("approved_by_admin_id") REFERENCES "admins"("u_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("c_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portfolio_item_images" ADD CONSTRAINT "portfolio_item_images_pid_fkey" FOREIGN KEY ("pid") REFERENCES "portfolio_items"("pid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_portfolio" ADD CONSTRAINT "contract_portfolio_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("c_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_portfolio" ADD CONSTRAINT "contract_portfolio_pid_fkey" FOREIGN KEY ("pid") REFERENCES "portfolio_items"("pid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chats" ADD CONSTRAINT "chats_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("u_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chats" ADD CONSTRAINT "chats_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("u_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "chats"("chat_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("u_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_noti_id_fkey" FOREIGN KEY ("noti_id") REFERENCES "notifications"("notification_id") ON DELETE SET NULL ON UPDATE CASCADE;
