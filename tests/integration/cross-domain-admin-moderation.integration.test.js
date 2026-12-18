import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  AdminRole,
  ApplicationStatus,
  ContractStatus,
  JobPostStatus,
  MilestoneStatus,
  NotificationType,
  PaymentStatus,
  ProviderDocStatus,
  ReviewStatus,
  UserStatus,
  trade_types,
} from '@prisma/client';
import {
  DEFAULT_PASSWORD,
  PDF_BYTES,
  PNG_BYTES,
  inDays,
  startCrossDomainEnv,
} from './helpers/crossDomainHelpers.js';

const TEST_EMAIL_DOMAIN = '@xd-adm.test.shatably.local';

let env;

before(async () => {
  env = await startCrossDomainEnv(TEST_EMAIL_DOMAIN);
});

after(async () => {
  if (env) await env.stop();
});

const verifiedProviderRole = (trade = trade_types.PLUMBING) => ({
  provider: {
    create: {
      description: 'Cross-domain admin test provider',
      doc_status: ProviderDocStatus.APPROVED,
      trades: { create: [{ trade }] },
      worker: { create: { hourly_rate: 150 } },
    },
  },
});

const createHiredContract = async ({ clientCookie, providerCookie, title, milestones }) => {
  const { api, expectData } = env;
  const bid = milestones.reduce((sum, m) => sum + Number(m.amount), 0);

  const { post } = await expectData(
    await api('/posts', clientCookie, {
      method: 'POST',
      json: {
        title,
        property_type: 'Apartment',
        location: 'Cairo',
        budget: bid,
        trades: [{ type: trade_types.PLUMBING, count: 1 }],
      },
    }),
    201
  );

  const { application } = await expectData(
    await api(`/posts/${post.post_id}/applications`, providerCookie, {
      method: 'POST',
      json: {
        bid,
        start_date: inDays(2),
        duration: '2 weeks',
        milestones,
      },
    }),
    201
  );

  const accepted = await expectData(
    await api(`/applications/${application.app_id}/status`, clientCookie, {
      method: 'PATCH',
      json: { status: ApplicationStatus.ACCEPTED },
    })
  );

  return {
    postId: post.post_id,
    appId: application.app_id,
    contractId: accepted.application.contract.c_id,
    milestones: application.milestones,
  };
};

describe('Cross-Domain Integration — Moderator & Super Admin User Stories', () => {
  // ───────────────────────────────────────────────────────────────────────────
  // US-ADM-01: Moderator End-to-End Dashboard Operations & Strict Red Lines
  // Docs -> Posts -> Contracts/Milestones Override -> Payments -> Reviews
  // (live avg_rating) -> Users Suspension (token kill) -> 403 Matrix
  // ───────────────────────────────────────────────────────────────────────────
  it('US-ADM-01: verifies moderator across all shared dashboard tabs and enforces admin & chat 403 boundaries', async () => {
    const { api, expectData, seedUser, loginAs, prisma } = env;

    const superAdmin = await seedUser('adm1-super', '+201099200001', {
      admin: { create: { role: AdminRole.SUPER_ADMIN } },
    });
    const client = await seedUser('adm1-client', '+201099200002', { client: { create: {} } });
    const pendingProvider = await seedUser('adm1-prov-pending', '+201099200003', {
      provider: {
        create: {
          description: 'Awaiting doc verification',
          doc_status: ProviderDocStatus.PENDING,
          trades: { create: [{ trade: trade_types.PLUMBING }] },
          worker: { create: { hourly_rate: 140 } },
        },
      },
    });
    const otherProvider = await seedUser(
      'adm1-prov-other',
      '+201099200004',
      verifiedProviderRole(trade_types.PLUMBING)
    );
    const flaggedUser = await seedUser('adm1-flagged', '+201099200005', { client: { create: {} } });

    const superCookie = await loginAs(superAdmin.email);
    const clientCookie = await loginAs(client.email);
    const pendingProvCookie = await loginAs(pendingProvider.email);
    const otherProvCookie = await loginAs(otherProvider.email);
    const flaggedCookie = await loginAs(flaggedUser.email);

    // 1. Super Admin creates a Moderator -> Moderator logs in & checks /auth/me
    const { admin: moderator } = await expectData(
      await api('/admin/admins', superCookie, {
        method: 'POST',
        json: {
          fname: 'Salma',
          lname: 'Moderator',
          email: `adm1-mod${TEST_EMAIL_DOMAIN}`,
          phone_num: '+201099200006',
          city: 'Cairo',
          password: DEFAULT_PASSWORD,
          role: AdminRole.MODERATOR,
        },
      }),
      201
    );
    assert.equal(moderator.role, AdminRole.MODERATOR);
    const modCookie = await loginAs(moderator.email);

    const modMe = await expectData(await api('/auth/me', modCookie));
    assert.equal(modMe.user.role, 'admin');
    assert.equal(modMe.user.admin_role, AdminRole.MODERATOR);

    // 2. Docs Tab: Provider uploads PDF -> Moderator lists PENDING, inspects docs + 302 redirect, approves
    const docForm = new FormData();
    docForm.append('docs', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'license.pdf');
    await expectData(
      await api('/providers/me/docs', pendingProvCookie, { method: 'POST', formData: docForm }),
      201
    );

    const pendingList = await expectData(
      await api(`/providers?doc_status=${ProviderDocStatus.PENDING}&q=adm1-prov-pending`, modCookie)
    );
    assert.equal(pendingList.items.some((p) => p.u_id === pendingProvider.u_id), true);

    const { docs } = await expectData(
      await api(`/providers/${pendingProvider.u_id}/docs`, modCookie)
    );
    assert.equal(docs.length, 1);

    const docFileRes = await api(
      `/providers/${pendingProvider.u_id}/docs/${docs[0].id}/file`,
      modCookie
    );
    assert.equal(docFileRes.status, 302);
    assert.match(docFileRes.headers.get('location'), /shatably-private\/provider-docs\//);

    await expectData(
      await api(`/providers/${pendingProvider.u_id}/doc-status`, modCookie, {
        method: 'PATCH',
        json: { status: ProviderDocStatus.APPROVED },
      })
    );

    // 3. Posts Tab: Moderator bans an OPEN post (cascades pending app + invitation, notifies owner), then unbans
    const { post: policyPost } = await expectData(
      await api('/posts', clientCookie, {
        method: 'POST',
        json: {
          title: 'Suspicious listing for moderation',
          property_type: 'Apartment',
          location: 'Cairo',
          trades: [{ type: trade_types.PLUMBING, count: 1 }],
        },
      }),
      201
    );
    const { application: bannedPostApp } = await expectData(
      await api(`/posts/${policyPost.post_id}/applications`, pendingProvCookie, {
        method: 'POST',
        json: {
          bid: 2000,
          start_date: inDays(3),
          duration: '2 days',
          milestones: [{ title: 'Work', amount: 2000, due_date: inDays(5) }],
        },
      }),
      201
    );
    const { invitation: bannedPostInv } = await expectData(
      await api(`/posts/${policyPost.post_id}/invitations`, clientCookie, {
        method: 'POST',
        json: { provider_id: otherProvider.u_id, message: 'Check this post' },
      }),
      201
    );

    const modOpenPosts = await expectData(await api(`/posts?status=${JobPostStatus.OPEN}`, modCookie));
    assert.equal(modOpenPosts.items.some((p) => p.post_id === policyPost.post_id), true);

    await expectData(
      await api(`/posts/${policyPost.post_id}/status`, modCookie, {
        method: 'PATCH',
        json: { status: JobPostStatus.BANNED, reason: 'Policy violation review' },
      })
    );
    const appAfterBan = await prisma.jobApplication.findUnique({
      where: { app_id: bannedPostApp.app_id },
    });
    assert.equal(appAfterBan.status, ApplicationStatus.REJECTED);
    assert.equal(
      await prisma.jobInvitation.findUnique({ where: { inv_id: bannedPostInv.inv_id } }),
      null
    );
    assert.ok(
      await prisma.notification.findFirst({
        where: {
          recipient_id: client.u_id,
          type: NotificationType.POST_STATUS,
          message: { contains: 'Policy violation review' },
        },
      })
    );

    // Moderator unbans BANNED -> OPEN
    const unbanned = await expectData(
      await api(`/posts/${policyPost.post_id}/status`, modCookie, {
        method: 'PATCH',
        json: { status: JobPostStatus.OPEN },
      })
    );
    assert.equal(unbanned.post.status, JobPostStatus.OPEN);

    // 4. Contracts & Milestone Guards: Moderator cannot mutate milestones (403) or force-complete (403), but can terminate an active contract
    const disputed = await createHiredContract({
      clientCookie,
      providerCookie: pendingProvCookie,
      title: 'Disputed pipe contract',
      milestones: [
        { title: 'Step 1', amount: 1500, due_date: inDays(5) },
        { title: 'Step 2', amount: 1500, due_date: inDays(10) },
      ],
    });
    const disputedMs1Path = `/contracts/${disputed.contractId}/milestones/${disputed.milestones[0].m_id}/status`;
    const modMilestoneRes = await api(disputedMs1Path, modCookie, {
      method: 'PATCH',
      json: { status: MilestoneStatus.IN_PROGRESS },
    });
    assert.equal(modMilestoneRes.status, 403);

    const modForceCompleteRes = await api(`/contracts/${disputed.contractId}/status`, modCookie, {
      method: 'PATCH',
      json: { status: ContractStatus.COMPLETED },
    });
    assert.equal(modForceCompleteRes.status, 403);

    const terminated = await expectData(
      await api(`/contracts/${disputed.contractId}/status`, modCookie, {
        method: 'PATCH',
        json: { status: ContractStatus.TERMINATED, reason: 'Dispute resolved by termination' },
      })
    );
    assert.equal(terminated.contract.status, ContractStatus.TERMINATED);

    // Further milestone updates on TERMINATED contract are blocked with 409
    const afterTermRes = await api(disputedMs1Path, pendingProvCookie, {
      method: 'PATCH',
      json: { status: MilestoneStatus.SUBMITTED },
    });
    assert.equal(afterTermRes.status, 409);

    // 5. Payments & Reviews Tabs: Complete 2 contracts -> Approve payment -> Unpublish abusive review -> avg_rating recomputes live
    const goodContract = await createHiredContract({
      clientCookie,
      providerCookie: pendingProvCookie,
      title: 'Good contract for 5-star review',
      milestones: [{ title: 'Full work', amount: 2000, due_date: inDays(6) }],
    });
    const goodMsPath = `/contracts/${goodContract.contractId}/milestones/${goodContract.milestones[0].m_id}/status`;
    await expectData(
      await api(goodMsPath, pendingProvCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    const goodDone = await expectData(
      await api(goodMsPath, clientCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.COMPLETED },
      })
    );
    const goodPaymentId = goodDone.milestone.payment.p_id;

    // Upload proof & Moderator approves payment
    const proofForm = new FormData();
    proofForm.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'mod-pay.png');
    await expectData(
      await api(`/payments/${goodPaymentId}/verification`, clientCookie, {
        method: 'POST',
        formData: proofForm,
      })
    );
    const pendingPayments = await expectData(
      await api(`/payments?status=${PaymentStatus.PENDING_VERIFICATION}`, modCookie)
    );
    assert.equal(pendingPayments.items.some((p) => p.p_id === goodPaymentId), true);
    await expectData(
      await api(`/payments/${goodPaymentId}/status`, modCookie, {
        method: 'PATCH',
        json: { status: PaymentStatus.COMPLETED },
      })
    );

    const abusiveContract = await createHiredContract({
      clientCookie,
      providerCookie: pendingProvCookie,
      title: 'Second contract for abusive review test',
      milestones: [{ title: 'Full work 2', amount: 2500, due_date: inDays(7) }],
    });
    const abusiveMsPath = `/contracts/${abusiveContract.contractId}/milestones/${abusiveContract.milestones[0].m_id}/status`;
    await expectData(
      await api(abusiveMsPath, pendingProvCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    await expectData(
      await api(abusiveMsPath, clientCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.COMPLETED },
      })
    );

    // Client writes a 5-star review + a 1-star abusive review -> avg_rating = 3.00
    await expectData(
      await api(`/contracts/${goodContract.contractId}/review`, clientCookie, {
        method: 'POST',
        json: { rating: 5, comment: 'Great work' },
      }),
      201
    );
    const { review: abusiveReview } = await expectData(
      await api(`/contracts/${abusiveContract.contractId}/review`, clientCookie, {
        method: 'POST',
        json: { rating: 1, comment: 'Spam abusive text' },
      }),
      201
    );

    const beforeModRating = await expectData(
      await api(`/providers/${pendingProvider.u_id}`, clientCookie)
    );
    assert.equal(Number(beforeModRating.provider.avg_rating), 3);

    // Moderator unpublishes the abusive review -> avg_rating immediately recomputes to 5.00
    await expectData(
      await api(`/reviews/${abusiveReview.r_id}/status`, modCookie, {
        method: 'PATCH',
        json: { status: ReviewStatus.UNPUBLISHED, reason: 'Abusive language' },
      })
    );
    const afterUnpubRating = await expectData(
      await api(`/providers/${pendingProvider.u_id}`, clientCookie)
    );
    assert.equal(Number(afterUnpubRating.provider.avg_rating), 5);

    // Hidden from public GET /reviews and provider's contract details, but visible to Moderator
    const publicReviews = await expectData(
      await api(`/reviews?providerId=${pendingProvider.u_id}`, clientCookie)
    );
    assert.equal(publicReviews.items.some((r) => r.r_id === abusiveReview.r_id), false);

    const provContractView = await expectData(
      await api(`/contracts/${abusiveContract.contractId}`, pendingProvCookie)
    );
    assert.equal(provContractView.review, null);

    const modReviews = await expectData(
      await api(`/reviews?providerId=${pendingProvider.u_id}`, modCookie)
    );
    assert.equal(modReviews.items.some((r) => r.r_id === abusiveReview.r_id), true);

    // 6. Users Tab: Moderator & Super Admin never see themselves in GET /users, and Moderator suspends Flagged User
    const modUsersList = await expectData(await api('/users?limit=100', modCookie));
    assert.equal(
      modUsersList.items.some((u) => u.u_id === moderator.u_id),
      false
    );
    const superUsersList = await expectData(await api('/users?limit=100', superCookie));
    assert.equal(
      superUsersList.items.some((u) => u.u_id === superAdmin.u_id),
      false
    );

    await expectData(
      await api(`/users/${flaggedUser.u_id}/status`, modCookie, {
        method: 'PATCH',
        json: { status: UserStatus.SUSPENDED },
      })
    );
    assert.ok(
      await prisma.notification.findFirst({
        where: { recipient_id: flaggedUser.u_id, type: NotificationType.ACCOUNT_STATUS },
      })
    );
    const flaggedRefresh = await api('/auth/refresh', flaggedCookie, { method: 'POST' });
    assert.equal(flaggedRefresh.status, 401);
    const flaggedLogin = await api('/auth/login', '', {
      method: 'POST',
      json: { email: flaggedUser.email, password: DEFAULT_PASSWORD },
    });
    assert.equal(flaggedLogin.status, 403);

    // 7. Strict Moderator Red Lines (403 Matrix)
    // 7a. Cannot change a Super Admin's status or own status
    assert.equal(
      (
        await api(`/users/${superAdmin.u_id}/status`, modCookie, {
          method: 'PATCH',
          json: { status: UserStatus.SUSPENDED },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await api(`/users/${moderator.u_id}/status`, modCookie, {
          method: 'PATCH',
          json: { status: UserStatus.SUSPENDED },
        })
      ).status,
      403
    );

    // 7b. Complete Chat Privacy Blackout (Rule 6) on a real active chat
    const { chat: realChat } = await expectData(
      await api('/chats', clientCookie, {
        method: 'POST',
        json: { provider_id: pendingProvider.u_id },
      }),
      201
    );
    assert.equal((await api('/chats', modCookie)).status, 403);
    assert.equal(
      (
        await api('/chats', modCookie, {
          method: 'POST',
          json: { provider_id: pendingProvider.u_id },
        })
      ).status,
      403
    );
    assert.equal((await api(`/chats/${realChat.chat_id}/messages`, modCookie)).status, 403);
    assert.equal(
      (
        await api(`/chats/${realChat.chat_id}/messages`, modCookie, {
          method: 'POST',
          json: { content: 'Moderator snooping' },
        })
      ).status,
      403
    );
    assert.equal(
      (await api(`/chats/${realChat.chat_id}/read`, modCookie, { method: 'PATCH' })).status,
      403
    );

    // 7c. Zero access to /admin/* super-admin endpoints
    assert.equal((await api('/admin/admins', modCookie)).status, 403);
    assert.equal(
      (
        await api('/admin/admins', modCookie, {
          method: 'POST',
          json: {
            fname: 'Blocked',
            lname: 'Admin',
            email: `blocked${TEST_EMAIL_DOMAIN}`,
            phone_num: '+201099200099',
            city: 'Cairo',
            password: DEFAULT_PASSWORD,
            role: AdminRole.MODERATOR,
          },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await api(`/admin/admins/${superAdmin.u_id}/role`, modCookie, {
          method: 'PATCH',
          json: { role: AdminRole.MODERATOR },
        })
      ).status,
      403
    );
    assert.equal(
      (await api(`/admin/admins/${superAdmin.u_id}`, modCookie, { method: 'DELETE' })).status,
      403
    );
    assert.equal((await api('/admin/stats', modCookie)).status, 403);
    assert.equal((await api('/admin/reports/users', modCookie)).status, 403);
    assert.ok(otherProvCookie);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // US-ADM-02: Super Admin Governance, Live Role Demotion, Financial Stored
  // Procedures & End-to-End JSON/CSV Reporting Audit
  // ───────────────────────────────────────────────────────────────────────────
  it('US-ADM-02: verifies super admin governance, zero-lag demotion/suspension, chat blackout, stored-procedure finance stats, and CSV formula safety', async () => {
    const { api, expectData, seedUser, loginAs, prisma } = env;

    const super1 = await seedUser('adm2-super1', '+201099200011', {
      admin: { create: { role: AdminRole.SUPER_ADMIN } },
    });
    const client = await seedUser('adm2-client', '+201099200012', { client: { create: {} } });
    const provider = await seedUser(
      'adm2-provider',
      '+201099200013',
      verifiedProviderRole(trade_types.PLUMBING)
    );

    const super1Cookie = await loginAs(super1.email);
    const clientCookie = await loginAs(client.email);
    const provCookie = await loginAs(provider.email);

    // 1. Super Admin 1 creates Admin 2 as SUPER_ADMIN -> lists admins without passwords -> Admin 2 reads /admin/stats
    const { admin: admin2 } = await expectData(
      await api('/admin/admins', super1Cookie, {
        method: 'POST',
        json: {
          fname: 'Tarek',
          lname: 'Governance',
          email: `adm2-super2${TEST_EMAIL_DOMAIN}`,
          phone_num: '+201099200014',
          city: 'Cairo',
          password: DEFAULT_PASSWORD,
          role: AdminRole.SUPER_ADMIN,
        },
      }),
      201
    );
    const admin2Cookie = await loginAs(admin2.email);

    const adminList = await expectData(await api('/admin/admins', super1Cookie));
    const admin2Row = adminList.items.find((a) => a.u_id === admin2.u_id);
    assert.ok(admin2Row);
    assert.equal(admin2Row.role, AdminRole.SUPER_ADMIN);
    assert.equal('password' in admin2Row, false);

    assert.equal((await api('/admin/stats', admin2Cookie)).status, 200);

    // 2. Zero-Lag Demotion & Suspension (using the exact same still-valid JWT cookie!)
    await expectData(
      await api(`/admin/admins/${admin2.u_id}/role`, super1Cookie, {
        method: 'PATCH',
        json: { role: AdminRole.MODERATOR },
      })
    );
    // Immediately blocked from /admin/stats, still allowed on moderator GET /users
    assert.equal((await api('/admin/stats', admin2Cookie)).status, 403);
    assert.equal((await api('/users', admin2Cookie)).status, 200);

    // Suspend Admin 2 -> immediately blocked from GET /users as well
    await expectData(
      await api(`/users/${admin2.u_id}/status`, super1Cookie, {
        method: 'PATCH',
        json: { status: UserStatus.SUSPENDED },
      })
    );
    assert.equal((await api('/users', admin2Cookie)).status, 403);

    // Self-delete is blocked (403); deleting suspended Admin 2 succeeds (204) and removes them from /admin/admins
    assert.equal(
      (await api(`/admin/admins/${super1.u_id}`, super1Cookie, { method: 'DELETE' })).status,
      403
    );
    assert.equal(
      (await api(`/admin/admins/${admin2.u_id}`, super1Cookie, { method: 'DELETE' })).status,
      204
    );
    const adminListAfterDelete = await expectData(await api('/admin/admins', super1Cookie));
    assert.equal(adminListAfterDelete.items.some((a) => a.u_id === admin2.u_id), false);

    // 3. Super Admin Chat Privacy Blackout (Rule 6 applies even to SUPER_ADMIN)
    assert.equal((await api('/chats', super1Cookie)).status, 403);
    assert.equal(
      (
        await api('/chats', super1Cookie, {
          method: 'POST',
          json: { provider_id: provider.u_id },
        })
      ).status,
      403
    );

    // 4. End-to-End Financial & Platform Stats Verification (parallel-safe 2005 window)
    // Contract 1: Post title starts with "=1+1" to test CSV formula-injection neutralization
    const c1 = await createHiredContract({
      clientCookie,
      providerCookie: provCookie,
      title: '=1+1 Villa wiring',
      milestones: [
        { title: 'MsA Paid', amount: 4000, due_date: inDays(5) },
        { title: 'MsB Corrected', amount: 6000, due_date: inDays(10) },
      ],
    });
    // Contract 2: 1 milestone left PENDING_VERIFICATION
    const c2 = await createHiredContract({
      clientCookie,
      providerCookie: provCookie,
      title: 'Garden piping',
      milestones: [{ title: 'MsC Pending', amount: 2000, due_date: inDays(8) }],
    });

    const completeMilestone = async (contractId, milestoneId) => {
      const path = `/contracts/${contractId}/milestones/${milestoneId}/status`;
      await expectData(
        await api(path, provCookie, {
          method: 'PATCH',
          json: { status: MilestoneStatus.SUBMITTED },
        })
      );
      const done = await expectData(
        await api(path, clientCookie, {
          method: 'PATCH',
          json: { status: MilestoneStatus.COMPLETED },
        })
      );
      return done.milestone.payment.p_id;
    };

    const uploadProof = async (paymentId, filename) => {
      const form = new FormData();
      form.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), filename);
      await expectData(
        await api(`/payments/${paymentId}/verification`, clientCookie, {
          method: 'POST',
          formData: form,
        })
      );
    };

    const payA = await completeMilestone(c1.contractId, c1.milestones[0].m_id);
    const payB = await completeMilestone(c1.contractId, c1.milestones[1].m_id);
    const payC = await completeMilestone(c2.contractId, c2.milestones[0].m_id);

    await uploadProof(payA, 'a.png');
    await uploadProof(payB, 'b.png');
    await uploadProof(payC, 'c.png');

    // Approve Payment A (final: rejecting COMPLETED -> 409) and reject Payment B directly without a reason
    await expectData(
      await api(`/payments/${payA}/status`, super1Cookie, {
        method: 'PATCH',
        json: { status: PaymentStatus.COMPLETED },
      })
    );
    const rejectCompletedRes = await api(`/payments/${payA}/status`, super1Cookie, {
      method: 'PATCH',
      json: { status: PaymentStatus.REJECTED },
    });
    assert.equal(rejectCompletedRes.status, 409);

    const rejectedB = await expectData(
      await api(`/payments/${payB}/status`, super1Cookie, {
        method: 'PATCH',
        json: { status: PaymentStatus.REJECTED },
      })
    );
    assert.equal(rejectedB.payment.status, PaymentStatus.REJECTED);
    const rejectedBRow = await prisma.payment.findUnique({ where: { p_id: payB } });
    assert.equal(rejectedBRow.paid_at, null);

    // Move this story's rows into isolated year 2005 (unused by any other parallel test file)
    const jan2005 = new Date('2005-01-15T10:00:00.000Z');
    const feb2005 = new Date('2005-02-15T10:00:00.000Z');

    await Promise.all([
      prisma.jobPost.update({ where: { post_id: c1.postId }, data: { created_at: jan2005 } }),
      prisma.jobPost.update({ where: { post_id: c2.postId }, data: { created_at: feb2005 } }),
      prisma.contract.update({ where: { c_id: c1.contractId }, data: { created_at: jan2005 } }),
      prisma.contract.update({ where: { c_id: c2.contractId }, data: { created_at: feb2005 } }),
      prisma.payment.update({
        where: { p_id: payA },
        data: { created_at: jan2005, paid_at: jan2005 },
      }),
      prisma.payment.update({
        where: { p_id: payB },
        data: { created_at: feb2005, paid_at: null },
      }),
      prisma.payment.update({
        where: { p_id: payC },
        data: { created_at: feb2005, paid_at: null },
      }),
    ]);

    const stats = await expectData(
      await api('/admin/stats?from=2005-01-01&to=2005-03-31', super1Cookie)
    );
    assert.equal(stats.posts.byStatus[JobPostStatus.COMPLETED], 2);
    assert.equal(stats.contracts.byStatus[ContractStatus.COMPLETED], 2);
    assert.equal(stats.payments.byStatus[PaymentStatus.COMPLETED], 1);
    assert.equal(stats.payments.byStatus[PaymentStatus.REJECTED], 1);
    assert.equal(stats.payments.byStatus[PaymentStatus.PENDING_VERIFICATION], 1);

    // Exact stored-procedure financial figures (10% fee):
    // Paid: MsA 4000 -> collected 4400, payout 4000, revenue 400
    // Outstanding: MsB 6000 (600 fee) + MsC 2000 (200 fee) = 800.00
    assert.deepEqual(stats.finance, {
      totalCollected: '4400.00',
      totalProviderPayouts: '4000.00',
      totalRevenue: '400.00',
      outstandingRevenue: '800.00',
      averageRevenuePerMilestone: '400.00',
      averageRevenuePerContract: '400.00',
      averageRevenuePerMonth: '133.33',
      averageContractValue: '6000.00',
      monthly: [
        { month: '2005-01', completedPayments: 1, collected: '4400.00', revenue: '400.00' },
        { month: '2005-02', completedPayments: 0, collected: '0.00', revenue: '0.00' },
        { month: '2005-03', completedPayments: 0, collected: '0.00', revenue: '0.00' },
      ],
    });

    // 5. Reports Audit (JSON & CSV + formula-injection neutralization)
    const range = 'from=2005-01-01&to=2005-03-31';
    const [postsJson, contractsJson, paymentsJson] = await Promise.all([
      expectData(await api(`/admin/reports/posts?${range}`, super1Cookie)),
      expectData(await api(`/admin/reports/contracts?${range}`, super1Cookie)),
      expectData(await api(`/admin/reports/payments?${range}`, super1Cookie)),
    ]);
    assert.equal(postsJson.rows.length, 2);
    assert.equal(contractsJson.rows.length, 2);
    assert.equal(paymentsJson.rows.length, 3);

    const postsCsvRes = await api(`/admin/reports/posts?${range}&format=csv`, super1Cookie);
    assert.equal(postsCsvRes.status, 200);
    assert.match(postsCsvRes.headers.get('content-type'), /text\/csv/);
    const postsCsvBytes = new Uint8Array(await postsCsvRes.arrayBuffer());
    // Raw UTF-8 BOM (EF BB BF) + leading single-quote neutralization for "=1+1 Villa wiring"
    assert.deepEqual([...postsCsvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
    const postsCsvText = new TextDecoder('utf-8').decode(postsCsvBytes);
    assert.equal(postsCsvText.includes("'=1+1 Villa wiring"), true);

    const paymentsCsvRes = await api(`/admin/reports/payments?${range}&format=csv`, super1Cookie);
    assert.equal(paymentsCsvRes.status, 200);
    const paymentsCsvLines = (await paymentsCsvRes.text()).trim().split('\r\n');
    assert.equal(paymentsCsvLines.length, 4); // 1 header + 3 payment rows
    assert.equal(paymentsCsvLines.some((line) => line.includes("'=1+1 Villa wiring")), true);
  });
});
