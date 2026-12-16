import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  AdminRole,
  ApplicationStatus,
  ContractStatus,
  InvitationStatus,
  JobPostStatus,
  MilestoneStatus,
  NotificationStatus,
  NotificationType,
  PaymentStatus,
  ProviderDocStatus,
  trade_types,
} from '@prisma/client';
import {
  DEFAULT_PASSWORD,
  PDF_BYTES,
  PNG_BYTES,
  inDays,
  startCrossDomainEnv,
  toCookieHeader,
} from './helpers/crossDomainHelpers.js';

const TEST_EMAIL_DOMAIN = '@xd-cp.test.shatably.local';

let env;

before(async () => {
  env = await startCrossDomainEnv(TEST_EMAIL_DOMAIN);
});

after(async () => {
  if (env) await env.stop();
});

describe('Cross-Domain Integration — Client & Provider User Stories', () => {
  // ───────────────────────────────────────────────────────────────────────────
  // US-CP-01: Full Single-Hire Marketplace Lifecycle
  // Auth -> Profiles/Docs -> Posts/Recommended -> Hiring -> Chat/Notifications
  // -> Contracts/Milestones -> Payments -> Reviews & Portfolio
  // ───────────────────────────────────────────────────────────────────────────
  it('US-CP-01: runs full single-hire journey from unverified signup to published review and portfolio', async () => {
    const { api, expectData, seedUser, loginAs, prisma, fakeStorage } = env;

    // Seed a moderator solely to verify provider docs and payment proofs
    const moderator = await seedUser('cp1-mod', '+201099100001', {
      admin: { create: { role: AdminRole.MODERATOR } },
    });
    const modCookie = await loginAs(moderator.email);

    // 1. Fresh Client & Worker Provider sign up via real /auth/signup/* routes
    const clientSignupRes = await api('/auth/signup/client', '', {
      method: 'POST',
      json: {
        fname: 'Karim',
        lname: 'Mansour',
        email: `cp1-client${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201099100002',
        password: DEFAULT_PASSWORD,
        city: 'Cairo',
      },
    });
    const { user: client } = await expectData(clientSignupRes, 201);
    const clientCookie = toCookieHeader(clientSignupRes);

    // Same Egyptian phone number without +20 prefix is rejected by validation (400)
    const noPrefixSignupRes = await api('/auth/signup/client', '', {
      method: 'POST',
      json: {
        fname: 'Duplicate',
        lname: 'NoPrefix',
        email: `cp1-noprefix${TEST_EMAIL_DOMAIN}`,
        phone_num: '01099100002',
        password: DEFAULT_PASSWORD,
        city: 'Cairo',
      },
    });
    assert.equal(noPrefixSignupRes.status, 400);

    const providerSignupRes = await api('/auth/signup/provider', '', {
      method: 'POST',
      json: {
        provider_type: 'worker',
        fname: 'Hassan',
        lname: 'Plumber',
        email: `cp1-worker${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201099100003',
        password: DEFAULT_PASSWORD,
        city: 'Cairo',
        description: 'Residential plumbing specialist',
        trades: [trade_types.PLUMBING],
        hourly_rate: 180,
      },
    });
    const { user: provider } = await expectData(providerSignupRes, 201);
    const providerCookie = toCookieHeader(providerSignupRes);

    // Client updates profile via PATCH /users/me
    const updatedClient = await expectData(
      await api('/users/me', clientCookie, {
        method: 'PATCH',
        json: { area: 'Maadi', preferred_lang: 'en' },
      })
    );
    assert.equal(updatedClient.user.area, 'Maadi');

    // 2. Client creates a multipart post with photo + PLUMBING trade
    const postForm = new FormData();
    postForm.append('title', 'Full bathroom plumbing renovation');
    postForm.append('description', 'Replace concealed pipes and install fixtures');
    postForm.append('property_type', 'Apartment');
    postForm.append('location', 'Cairo');
    postForm.append('budget', '12000');
    postForm.append('trades', JSON.stringify([{ type: trade_types.PLUMBING, count: 1 }]));
    postForm.append('photos', new Blob([PNG_BYTES], { type: 'image/png' }), 'bath.png');

    const { post } = await expectData(
      await api('/posts', clientCookie, { method: 'POST', formData: postForm }),
      201
    );
    assert.equal(post.status, JobPostStatus.OPEN);
    assert.equal(post.photos.length, 1);

    // Unverified provider barriers: hidden from search, cannot chat, cannot apply
    const searchBefore = await expectData(
      await api(`/providers?q=Hassan&trade=${trade_types.PLUMBING}`, clientCookie)
    );
    assert.equal(searchBefore.items.some((p) => p.u_id === provider.u_id), false);

    const chatBeforeVerify = await api('/chats', clientCookie, {
      method: 'POST',
      json: { provider_id: provider.u_id },
    });
    assert.equal(chatBeforeVerify.status, 404);

    const applyBeforeVerify = await api(`/posts/${post.post_id}/applications`, providerCookie, {
      method: 'POST',
      json: {
        bid: 12000,
        start_date: inDays(3),
        duration: '2 weeks',
        milestones: [
          { title: 'Rough-in', amount: 4000, due_date: inDays(7) },
          { title: 'Finishing', amount: 8000, due_date: inDays(14) },
        ],
      },
    });
    assert.equal(applyBeforeVerify.status, 403);

    // 3. Provider uploads verification PDF -> Moderator approves -> DOC_STATUS notification
    const docForm = new FormData();
    docForm.append('docs', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'id-card.pdf');
    const { docs } = await expectData(
      await api('/providers/me/docs', providerCookie, { method: 'POST', formData: docForm }),
      201
    );
    assert.equal(docs.length, 1);

    const verifiedRes = await expectData(
      await api(`/providers/${provider.u_id}/doc-status`, modCookie, {
        method: 'PATCH',
        json: { status: ProviderDocStatus.APPROVED },
      })
    );
    assert.equal(verifiedRes.provider.doc_status, ProviderDocStatus.APPROVED);

    const unreadAfterVerify = await expectData(
      await api('/notifications/unread-count', providerCookie)
    );
    assert.ok(unreadAfterVerify.count >= 1);

    const provNotis = await expectData(await api('/notifications?status=UNREAD', providerCookie));
    const docNoti = provNotis.items.find((n) => n.type === NotificationType.DOC_STATUS);
    assert.ok(docNoti);
    await expectData(
      await api(`/notifications/${docNoti.notification_id}/read`, providerCookie, {
        method: 'PATCH',
      })
    );

    // 4. Verified provider updates trades/profile, finds post in /posts/recommended, and applies
    const updatedProvider = await expectData(
      await api('/providers/me', providerCookie, {
        method: 'PATCH',
        json: {
          trades: [trade_types.PLUMBING, trade_types.TILING],
          hourly_rate: 200,
          experience: '10 years residential finishing',
        },
      })
    );
    assert.deepEqual(
      updatedProvider.provider.trades.slice().sort(),
      [trade_types.PLUMBING, trade_types.TILING].sort()
    );

    const recommended = await expectData(await api('/posts/recommended', providerCookie));
    assert.equal(recommended.items.some((p) => p.post_id === post.post_id), true);

    const postForProvider = await expectData(await api(`/posts/${post.post_id}`, providerCookie));
    assert.equal(postForProvider.permissions.canApply, true);
    assert.equal('applications' in postForProvider, false);

    const { application } = await expectData(
      await api(`/posts/${post.post_id}/applications`, providerCookie, {
        method: 'POST',
        json: {
          bid: 12000,
          message: 'Ready to start this week',
          start_date: inDays(3),
          duration: '2 weeks',
          milestones: [
            { title: 'Ms1 Rough-in', amount: 4000, due_date: inDays(7) },
            { title: 'Ms2 Fixtures', amount: 8000, due_date: inDays(14) },
          ],
        },
      }),
      201
    );
    assert.equal(application.status, ApplicationStatus.PENDING);

    // Client received NEW_APPLICATION notification
    const clientNotisAfterApp = await expectData(
      await api('/notifications?status=UNREAD', clientCookie)
    );
    assert.equal(
      clientNotisAfterApp.items.some((n) => n.type === NotificationType.NEW_APPLICATION),
      true
    );

    // 5. Contact privacy before contract + Chat + burst notification deduplication
    const provBeforeContract = await expectData(
      await api(`/providers/${provider.u_id}`, clientCookie)
    );
    assert.equal(provBeforeContract.permissions.canChat, true);
    assert.equal('email' in provBeforeContract.provider, false);
    assert.equal('phone_num' in provBeforeContract.provider, false);

    const { chat } = await expectData(
      await api('/chats', clientCookie, {
        method: 'POST',
        json: { provider_id: provider.u_id },
      }),
      201
    );

    // Client sends 2 burst messages -> provider gets only 1 unread NEW_MESSAGE notification
    await expectData(
      await api(`/chats/${chat.chat_id}/messages`, clientCookie, {
        method: 'POST',
        json: { content: 'Can you bring German PPR pipes?' },
      }),
      201
    );
    await expectData(
      await api(`/chats/${chat.chat_id}/messages`, clientCookie, {
        method: 'POST',
        json: { content: 'Also confirm morning start time.' },
      }),
      201
    );
    const unreadMsgNotis = await prisma.notification.count({
      where: {
        recipient_id: provider.u_id,
        type: NotificationType.NEW_MESSAGE,
        status: NotificationStatus.UNREAD,
      },
    });
    assert.equal(unreadMsgNotis, 1);

    const readChat = await expectData(
      await api(`/chats/${chat.chat_id}/read`, providerCookie, { method: 'PATCH' })
    );
    assert.equal(readChat.updated, 2);

    // 6. Client reviews post details and accepts application -> Contract ACTIVE, Post IN_PROGRESS, Contact revealed
    const postForClient = await expectData(await api(`/posts/${post.post_id}`, clientCookie));
    assert.equal(postForClient.applications.length, 1);
    assert.equal(postForClient.applications[0].permissions.canAccept, true);

    const accepted = await expectData(
      await api(`/applications/${application.app_id}/status`, clientCookie, {
        method: 'PATCH',
        json: { status: ApplicationStatus.ACCEPTED },
      })
    );
    const contractId = accepted.application.contract.c_id;
    assert.equal(accepted.application.status, ApplicationStatus.ACCEPTED);

    const postAfterAccept = await expectData(await api(`/posts/${post.post_id}`, clientCookie));
    assert.equal(postAfterAccept.post.status, JobPostStatus.IN_PROGRESS);

    const provAfterContract = await expectData(
      await api(`/providers/${provider.u_id}`, clientCookie)
    );
    assert.equal(provAfterContract.provider.email, provider.email);
    assert.equal(provAfterContract.provider.phone_num, '+201099100003');

    // 7. Milestone 1 delivery -> rejection loop -> completion -> Payment 1 created & verified
    const [ms1, ms2] = application.milestones;
    const ms1Path = `/contracts/${contractId}/milestones/${ms1.m_id}/status`;
    const ms2Path = `/contracts/${contractId}/milestones/${ms2.m_id}/status`;

    await expectData(
      await api(ms1Path, providerCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.IN_PROGRESS },
      })
    );
    await expectData(
      await api(ms1Path, providerCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    await expectData(
      await api(ms1Path, clientCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.REJECTED, reason: 'Pressure test not completed yet' },
      })
    );
    await expectData(
      await api(ms1Path, providerCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    const ms1Done = await expectData(
      await api(ms1Path, clientCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.COMPLETED },
      })
    );
    assert.equal(ms1Done.contract.status, ContractStatus.ACTIVE);
    const payment1Id = ms1Done.milestone.payment.p_id;
    assert.equal(ms1Done.milestone.payment.status, PaymentStatus.UNPAID);
    assert.equal(ms1Done.milestone.payment.fee_amount, '400.00');
    assert.equal(ms1Done.milestone.payment.total_amount, '4400.00');

    // Client uploads payment 1 proof -> Provider blocked from viewing proof -> Moderator verifies 302 + approves
    const proof1Form = new FormData();
    proof1Form.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'ms1-receipt.png');
    await expectData(
      await api(`/payments/${payment1Id}/verification`, clientCookie, {
        method: 'POST',
        formData: proof1Form,
      })
    );

    const provPayments = await expectData(await api('/payments', providerCookie));
    assert.equal(provPayments.items.length, 1);
    assert.equal(provPayments.items[0].status, PaymentStatus.PENDING_VERIFICATION);
    assert.equal(provPayments.items[0].permissions.canViewProof, false);

    const provProofRes = await api(`/payments/${payment1Id}/verification`, providerCookie);
    assert.equal(provProofRes.status, 403);

    const modProofRes = await api(`/payments/${payment1Id}/verification`, modCookie);
    assert.equal(modProofRes.status, 302);
    assert.match(modProofRes.headers.get('location'), /shatably-private\/payment-proofs\//);

    const pay1Approved = await expectData(
      await api(`/payments/${payment1Id}/status`, modCookie, {
        method: 'PATCH',
        json: { status: PaymentStatus.COMPLETED },
      })
    );
    assert.equal(pay1Approved.payment.status, PaymentStatus.COMPLETED);
    const pay1Row = await prisma.payment.findUnique({ where: { p_id: payment1Id } });
    assert.ok(pay1Row.paid_at);

    // 8. Milestone 2 completion -> Payment 2 spawned + Contract COMPLETED + Post COMPLETED
    await expectData(
      await api(ms2Path, providerCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    const ms2Done = await expectData(
      await api(ms2Path, clientCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.COMPLETED },
      })
    );
    assert.equal(ms2Done.contract.status, ContractStatus.COMPLETED);
    const payment2Id = ms2Done.milestone.payment.p_id;

    const postAfterComplete = await expectData(await api(`/posts/${post.post_id}`, clientCookie));
    assert.equal(postAfterComplete.post.status, JobPostStatus.COMPLETED);

    const proof2Form = new FormData();
    proof2Form.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'ms2-receipt.png');
    await expectData(
      await api(`/payments/${payment2Id}/verification`, clientCookie, {
        method: 'POST',
        formData: proof2Form,
      })
    );
    await expectData(
      await api(`/payments/${payment2Id}/status`, modCookie, {
        method: 'PATCH',
        json: { status: PaymentStatus.COMPLETED },
      })
    );

    // 9. Post-completion Trust: Client reviews contract -> avg_rating = 5.00; Provider adds portfolio + image
    const contractBeforeReview = await expectData(
      await api(`/contracts/${contractId}`, clientCookie)
    );
    assert.equal(contractBeforeReview.permissions.canReview, true);

    const { review } = await expectData(
      await api(`/contracts/${contractId}/review`, clientCookie, {
        method: 'POST',
        json: { rating: 5, comment: 'Clean installation and on time' },
      }),
      201
    );
    assert.equal(review.rating, 5);

    const provMe = await expectData(await api('/auth/me', providerCookie));
    assert.equal(Number(provMe.user.provider.avg_rating), 5);

    const portForm = new FormData();
    portForm.append('contract_id', contractId);
    portForm.append('title', 'Maadi Bathroom Plumbing Overhaul');
    portForm.append('description', 'Complete PPR piping and sanitary fixtures');
    portForm.append('images', new Blob([PNG_BYTES], { type: 'image/png' }), 'after-1.png');

    const { item: portfolioItem } = await expectData(
      await api('/providers/me/portfolio', providerCookie, {
        method: 'POST',
        formData: portForm,
      }),
      201
    );
    assert.equal(portfolioItem.images.length, 1);

    const extraImgForm = new FormData();
    extraImgForm.append('images', new Blob([PNG_BYTES], { type: 'image/png' }), 'after-2.png');
    const { item: portfolioUpdated } = await expectData(
      await api(`/providers/me/portfolio/${portfolioItem.pid}/images`, providerCookie, {
        method: 'POST',
        formData: extraImgForm,
      }),
      201
    );
    assert.equal(portfolioUpdated.images.length, 2);

    // Duplicate portfolio for the same contract is rejected with 409
    const dupForm = new FormData();
    dupForm.append('contract_id', contractId);
    dupForm.append('title', 'Duplicate portfolio');
    const dupRes = await api('/providers/me/portfolio', providerCookie, {
      method: 'POST',
      formData: dupForm,
    });
    assert.equal(dupRes.status, 409);

    // Public profile reflects rating + portfolio preview + public S3 objects
    const publicProfile = await expectData(await api(`/providers/${provider.u_id}`, clientCookie));
    assert.equal(Number(publicProfile.provider.avg_rating), 5);
    assert.equal(publicProfile.portfolioCount, 1);
    assert.equal(publicProfile.portfolio.length, 1);
    assert.ok(
      [...fakeStorage.store.keys()].some((k) => k.startsWith('shatably-public/portfolio/'))
    );
  });

  // ───────────────────────────────────────────────────────────────────────────
  // US-CP-02: Multi-Trade Project — Invitations, Contracting Company + Worker
  // Dual Contracts, Chat Spam Guard & Gated Post Auto-Completion
  // ───────────────────────────────────────────────────────────────────────────
  it('US-CP-02: handles multi-trade dual contracts (company + worker), invitation auto-accept, chat Rule 5, and gated post completion', async () => {
    const { api, expectData, seedUser, loginAs, prisma } = env;

    const clientA = await seedUser('cp2-clienta', '+201099100011', { client: { create: {} } });
    const clientB = await seedUser('cp2-clientb', '+201099100012', { client: { create: {} } });

    const company = await seedUser('cp2-company', '+201099100013', {
      provider: {
        create: {
          description: 'Gypsum board & ceilings contractor',
          doc_status: ProviderDocStatus.APPROVED,
          trades: { create: [{ trade: trade_types.GYPSUM_BOARD }] },
          contractingCompany: {
            create: { name: 'Delta Interior Co', rep_title: 'Operations Director' },
          },
        },
      },
    });
    const worker = await seedUser('cp2-worker', '+201099100014', {
      provider: {
        create: {
          description: 'Licensed electrical technician',
          doc_status: ProviderDocStatus.APPROVED,
          trades: { create: [{ trade: trade_types.ELECTRICAL }] },
          worker: { create: { hourly_rate: 160 } },
        },
      },
    });
    const decliningProv = await seedUser('cp2-decline', '+201099100015', {
      provider: {
        create: {
          description: 'Electrical freelancer',
          doc_status: ProviderDocStatus.APPROVED,
          trades: { create: [{ trade: trade_types.ELECTRICAL }] },
          worker: { create: { hourly_rate: 140 } },
        },
      },
    });
    const unrelatedProv = await seedUser('cp2-unrelated', '+201099100016', {
      provider: {
        create: {
          description: 'Unrelated painter',
          doc_status: ProviderDocStatus.APPROVED,
          trades: { create: [{ trade: trade_types.PAINTING }] },
          worker: { create: { hourly_rate: 120 } },
        },
      },
    });

    const clientACookie = await loginAs(clientA.email);
    const clientBCookie = await loginAs(clientB.email);
    const companyCookie = await loginAs(company.email);
    const workerCookie = await loginAs(worker.email);
    const decliningCookie = await loginAs(decliningProv.email);
    const unrelatedCookie = await loginAs(unrelatedProv.email);

    // 1. Client A creates a 2-trade post; Client B gets 404
    const { post } = await expectData(
      await api('/posts', clientACookie, {
        method: 'POST',
        json: {
          title: 'Living room ceiling & wiring upgrade',
          property_type: 'Villa',
          location: 'Cairo',
          budget: 20000,
          trades: [
            { type: trade_types.GYPSUM_BOARD, count: 1 },
            { type: trade_types.ELECTRICAL, count: 1 },
          ],
        },
      }),
      201
    );
    assert.equal((await api(`/posts/${post.post_id}`, clientBCookie)).status, 404);

    // 2. Client A searches with forPost & invites Company + Declining Provider
    const searchForPost = await expectData(
      await api(`/providers?forPost=${post.post_id}&type=contracting_company`, clientACookie)
    );
    const companyCard = searchForPost.items.find((p) => p.u_id === company.u_id);
    assert.ok(companyCard);
    assert.equal(companyCard.alreadyInvited, false);
    assert.equal(companyCard.permissions.canInvite, true);

    const { invitation: compInv } = await expectData(
      await api(`/posts/${post.post_id}/invitations`, clientACookie, {
        method: 'POST',
        json: { provider_id: company.u_id, message: 'Interested in your gypsum work' },
      }),
      201
    );
    const { invitation: decInv } = await expectData(
      await api(`/posts/${post.post_id}/invitations`, clientACookie, {
        method: 'POST',
        json: { provider_id: decliningProv.u_id, message: 'Need electrical rewiring' },
      }),
      201
    );

    // 3. Declining provider declines invitation -> INVITATION_STATUS to Client A
    const declined = await expectData(
      await api(`/invitations/${decInv.inv_id}/status`, decliningCookie, {
        method: 'PATCH',
        json: { status: InvitationStatus.DECLINED, reason: 'Booked until next month' },
      })
    );
    assert.equal(declined.invitation.status, InvitationStatus.DECLINED);
    const declineNoti = await prisma.notification.findFirst({
      where: { recipient_id: clientA.u_id, type: NotificationType.INVITATION_STATUS },
    });
    assert.ok(declineNoti);

    // 4. Chat Rule 5: Unrelated provider blocked (403); invited Company allowed (201)
    const spamChatRes = await api('/chats', unrelatedCookie, {
      method: 'POST',
      json: { client_id: clientA.u_id },
    });
    assert.equal(spamChatRes.status, 403);

    const companyChatRes = await api('/chats', companyCookie, {
      method: 'POST',
      json: { client_id: clientA.u_id },
    });
    assert.equal(companyChatRes.status, 201);

    // 5. Company applies -> auto-accepts its PENDING invitation; Worker applies & edits bid
    const { application: compApp } = await expectData(
      await api(`/posts/${post.post_id}/applications`, companyCookie, {
        method: 'POST',
        json: {
          bid: 10000,
          start_date: inDays(2),
          duration: '10 days',
          milestones: [{ title: 'Gypsum ceiling', amount: 10000, due_date: inDays(12) }],
        },
      }),
      201
    );
    const invAfterApply = await prisma.jobInvitation.findUnique({
      where: { inv_id: compInv.inv_id },
    });
    assert.equal(invAfterApply.status, InvitationStatus.ACCEPTED);

    const { application: workerAppInitial } = await expectData(
      await api(`/posts/${post.post_id}/applications`, workerCookie, {
        method: 'POST',
        json: {
          bid: 7000,
          start_date: inDays(3),
          duration: '1 week',
          milestones: [{ title: 'Wiring phase', amount: 7000, due_date: inDays(10) }],
        },
      }),
      201
    );
    const { application: workerApp } = await expectData(
      await api(`/applications/${workerAppInitial.app_id}`, workerCookie, {
        method: 'PATCH',
        json: {
          bid: 8000,
          milestones: [{ title: 'Wiring & smart switches', amount: 8000, due_date: inDays(11) }],
        },
      })
    );
    assert.equal(Number(workerApp.bid), 8000);

    // 6. Client A accepts Company -> Contract 1 ACTIVE, Post IN_PROGRESS, Worker stays PENDING (Rule 3)
    const compAccepted = await expectData(
      await api(`/applications/${compApp.app_id}/status`, clientACookie, {
        method: 'PATCH',
        json: { status: ApplicationStatus.ACCEPTED },
      })
    );
    const contract1Id = compAccepted.application.contract.c_id;

    const workerAppStillPending = await expectData(
      await api(`/applications/${workerApp.app_id}`, workerCookie)
    );
    assert.equal(workerAppStillPending.application.status, ApplicationStatus.PENDING);

    // Client A also hires Worker on the same IN_PROGRESS post -> Contract 2 ACTIVE
    const workerAccepted = await expectData(
      await api(`/applications/${workerApp.app_id}/status`, clientACookie, {
        method: 'PATCH',
        json: { status: ApplicationStatus.ACCEPTED },
      })
    );
    const contract2Id = workerAccepted.application.contract.c_id;

    // 7. Company finishes Contract 1 -> Contract 1 COMPLETED, Post MUST stay IN_PROGRESS
    const compMsPath = `/contracts/${contract1Id}/milestones/${compApp.milestones[0].m_id}/status`;
    await expectData(
      await api(compMsPath, companyCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    const compDone = await expectData(
      await api(compMsPath, clientACookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.COMPLETED },
      })
    );
    assert.equal(compDone.contract.status, ContractStatus.COMPLETED);

    const postMidway = await expectData(await api(`/posts/${post.post_id}`, clientACookie));
    assert.equal(postMidway.post.status, JobPostStatus.IN_PROGRESS);

    // Client A can already review Contract 1 and Company can already add portfolio
    await expectData(
      await api(`/contracts/${contract1Id}/review`, clientACookie, {
        method: 'POST',
        json: { rating: 4, comment: 'Solid gypsum work' },
      }),
      201
    );
    const compPortForm = new FormData();
    compPortForm.append('contract_id', contract1Id);
    compPortForm.append('title', 'Villa Gypsum Ceiling');
    await expectData(
      await api('/providers/me/portfolio', companyCookie, {
        method: 'POST',
        formData: compPortForm,
      }),
      201
    );

    // 8. Worker finishes Contract 2 -> Contract 2 COMPLETED AND Post auto-transitions to COMPLETED
    const workerMsPath = `/contracts/${contract2Id}/milestones/${workerApp.milestones[0].m_id}/status`;
    await expectData(
      await api(workerMsPath, workerCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    const workerDone = await expectData(
      await api(workerMsPath, clientACookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.COMPLETED },
      })
    );
    assert.equal(workerDone.contract.status, ContractStatus.COMPLETED);

    const postFinal = await expectData(await api(`/posts/${post.post_id}`, clientACookie));
    assert.equal(postFinal.post.status, JobPostStatus.COMPLETED);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // US-CP-03: Recovery & Cancellation Journeys
  // Doc Rejection Re-upload -> Post Cancel Cascade -> Payment Proof Re-upload
  // -> Password Change Refresh-Token Revocation
  // ───────────────────────────────────────────────────────────────────────────
  it('US-CP-03: verifies doc rejection recovery, post cancel cascade, payment proof replacement, and password-change token revocation', async () => {
    const { api, expectData, seedUser, loginAs, prisma, fakeStorage } = env;

    const moderator = await seedUser('cp3-mod', '+201099100021', {
      admin: { create: { role: AdminRole.MODERATOR } },
    });
    const client = await seedUser('cp3-client', '+201099100022', { client: { create: {} } });
    const provRecover = await seedUser('cp3-prov1', '+201099100023', {
      provider: {
        create: {
          description: 'Pending painter',
          doc_status: ProviderDocStatus.PENDING,
          trades: { create: [{ trade: trade_types.PAINTING }] },
          worker: { create: { hourly_rate: 110 } },
        },
      },
    });
    const provApplicant = await seedUser('cp3-prov2', '+201099100024', {
      provider: {
        create: {
          description: 'Verified carpenter',
          doc_status: ProviderDocStatus.APPROVED,
          trades: { create: [{ trade: trade_types.CARPENTRY }] },
          worker: { create: { hourly_rate: 150 } },
        },
      },
    });
    const provInvitee = await seedUser('cp3-prov3', '+201099100025', {
      provider: {
        create: {
          description: 'Verified carpenter 2',
          doc_status: ProviderDocStatus.APPROVED,
          trades: { create: [{ trade: trade_types.CARPENTRY }] },
          worker: { create: { hourly_rate: 170 } },
        },
      },
    });
    const provUnrelated = await seedUser('cp3-prov4', '+201099100026', {
      provider: {
        create: {
          description: 'Verified bystander',
          doc_status: ProviderDocStatus.APPROVED,
          trades: { create: [{ trade: trade_types.CARPENTRY }] },
          worker: { create: { hourly_rate: 130 } },
        },
      },
    });

    const modCookie = await loginAs(moderator.email);
    const clientCookie = await loginAs(client.email);
    const provRecoverCookie = await loginAs(provRecover.email);
    const provAppCookie = await loginAs(provApplicant.email);
    const provInvCookie = await loginAs(provInvitee.email);
    const provUnrelatedCookie = await loginAs(provUnrelated.email);

    // 1. Doc rejection -> re-upload resets REJECTED -> PENDING -> Approved -> DELETE blocked (409)
    const docForm1 = new FormData();
    docForm1.append('docs', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'blurry-id.pdf');
    await expectData(
      await api('/providers/me/docs', provRecoverCookie, { method: 'POST', formData: docForm1 }),
      201
    );

    await expectData(
      await api(`/providers/${provRecover.u_id}/doc-status`, modCookie, {
        method: 'PATCH',
        json: { status: ProviderDocStatus.REJECTED },
      })
    );
    const afterRejectRow = await prisma.provider.findUnique({ where: { u_id: provRecover.u_id } });
    assert.equal(afterRejectRow.doc_status, ProviderDocStatus.REJECTED);

    const docForm2 = new FormData();
    docForm2.append('docs', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'clear-id.pdf');
    const { docs: uploaded2 } = await expectData(
      await api('/providers/me/docs', provRecoverCookie, { method: 'POST', formData: docForm2 }),
      201
    );
    const afterReuploadRow = await prisma.provider.findUnique({ where: { u_id: provRecover.u_id } });
    assert.equal(afterReuploadRow.doc_status, ProviderDocStatus.PENDING);

    await expectData(
      await api(`/providers/${provRecover.u_id}/doc-status`, modCookie, {
        method: 'PATCH',
        json: { status: ProviderDocStatus.APPROVED },
      })
    );
    const deleteApprovedDoc = await api(`/providers/me/docs/${uploaded2[0].id}`, provRecoverCookie, {
      method: 'DELETE',
    });
    assert.equal(deleteApprovedDoc.status, 409);

    // 2. Post cancel cascade: rejects pending application, deletes pending invitation, hides post from bystander
    const { post: post1 } = await expectData(
      await api('/posts', clientCookie, {
        method: 'POST',
        json: {
          title: 'Custom oak doors',
          property_type: 'Apartment',
          location: 'Cairo',
          trades: [{ type: trade_types.CARPENTRY, count: 1 }],
        },
      }),
      201
    );
    const { application: pendingApp } = await expectData(
      await api(`/posts/${post1.post_id}/applications`, provAppCookie, {
        method: 'POST',
        json: {
          bid: 5000,
          start_date: inDays(4),
          duration: '1 week',
          milestones: [{ title: 'Doors', amount: 5000, due_date: inDays(10) }],
        },
      }),
      201
    );
    const { invitation: pendingInv } = await expectData(
      await api(`/posts/${post1.post_id}/invitations`, clientCookie, {
        method: 'POST',
        json: { provider_id: provInvitee.u_id, message: 'Interested?' },
      }),
      201
    );

    await expectData(
      await api(`/posts/${post1.post_id}/status`, clientCookie, {
        method: 'PATCH',
        json: { status: JobPostStatus.CANCELLED },
      })
    );

    const appAfterCancel = await prisma.jobApplication.findUnique({
      where: { app_id: pendingApp.app_id },
    });
    assert.equal(appAfterCancel.status, ApplicationStatus.REJECTED);

    const invAfterCancel = await prisma.jobInvitation.findUnique({
      where: { inv_id: pendingInv.inv_id },
    });
    assert.equal(invAfterCancel, null);

    // Bystander provider gets 404; past applicant can still view history with canApply: false
    assert.equal((await api(`/posts/${post1.post_id}`, provUnrelatedCookie)).status, 404);
    const pastApplicantView = await expectData(
      await api(`/posts/${post1.post_id}`, provAppCookie)
    );
    assert.equal(pastApplicantView.post.status, JobPostStatus.CANCELLED);
    assert.equal(pastApplicantView.permissions.canApply, false);

    // Both affected providers received notifications
    const [appNoti, invNoti] = await Promise.all([
      prisma.notification.findFirst({
        where: { recipient_id: provApplicant.u_id, type: NotificationType.APPLICATION_STATUS },
      }),
      prisma.notification.findFirst({
        where: { recipient_id: provInvitee.u_id, type: NotificationType.INVITATION_STATUS },
      }),
    ]);
    assert.ok(appNoti);
    assert.ok(invNoti);

    // 3. Payment proof rejection -> re-upload replaces old private S3 object -> approval
    const { post: post2 } = await expectData(
      await api('/posts', clientCookie, {
        method: 'POST',
        json: {
          title: 'Kitchen cabinets',
          property_type: 'Apartment',
          location: 'Cairo',
          trades: [{ type: trade_types.CARPENTRY, count: 1 }],
        },
      }),
      201
    );
    const { application: app2 } = await expectData(
      await api(`/posts/${post2.post_id}/applications`, provAppCookie, {
        method: 'POST',
        json: {
          bid: 3000,
          start_date: inDays(2),
          duration: '5 days',
          milestones: [{ title: 'Install cabinets', amount: 3000, due_date: inDays(6) }],
        },
      }),
      201
    );
    const accepted2 = await expectData(
      await api(`/applications/${app2.app_id}/status`, clientCookie, {
        method: 'PATCH',
        json: { status: ApplicationStatus.ACCEPTED },
      })
    );
    const c2Id = accepted2.application.contract.c_id;
    const msPath = `/contracts/${c2Id}/milestones/${app2.milestones[0].m_id}/status`;
    await expectData(
      await api(msPath, provAppCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    const done2 = await expectData(
      await api(msPath, clientCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.COMPLETED },
      })
    );
    const paymentId = done2.milestone.payment.p_id;

    const proofsBefore = new Set(
      [...fakeStorage.store.keys()].filter((k) => k.startsWith('shatably-private/payment-proofs/'))
    );
    const badProof = new FormData();
    badProof.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'bad-receipt.png');
    await expectData(
      await api(`/payments/${paymentId}/verification`, clientCookie, {
        method: 'POST',
        formData: badProof,
      })
    );
    const firstProofKey = [...fakeStorage.store.keys()].find(
      (k) => k.startsWith('shatably-private/payment-proofs/') && !proofsBefore.has(k)
    );
    assert.ok(firstProofKey);

    await expectData(
      await api(`/payments/${paymentId}/status`, modCookie, {
        method: 'PATCH',
        json: { status: PaymentStatus.REJECTED, reason: 'Unreadable transfer reference' },
      })
    );

    const goodProof = new FormData();
    goodProof.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'good-receipt.png');
    const reuploaded = await expectData(
      await api(`/payments/${paymentId}/verification`, clientCookie, {
        method: 'POST',
        formData: goodProof,
      })
    );
    assert.equal(reuploaded.payment.status, PaymentStatus.PENDING_VERIFICATION);
    assert.equal(fakeStorage.store.has(firstProofKey), false);

    const approved = await expectData(
      await api(`/payments/${paymentId}/status`, modCookie, {
        method: 'PATCH',
        json: { status: PaymentStatus.COMPLETED },
      })
    );
    assert.equal(approved.payment.status, PaymentStatus.COMPLETED);

    // 4. Password change revokes prior refresh session and requires login with new password
    const newPassword = 'NewPassword456!';
    await expectData(
      await api('/auth/change-password', clientCookie, {
        method: 'POST',
        json: {
          oldPassword: DEFAULT_PASSWORD,
          newPassword,
          confirmPassword: newPassword,
        },
      })
    );

    // Old refresh cookie must fail with 401
    const staleRefreshRes = await api('/auth/refresh', clientCookie, { method: 'POST' });
    assert.equal(staleRefreshRes.status, 401);

    // Old password fails login, new password succeeds
    const oldLoginRes = await api('/auth/login', '', {
      method: 'POST',
      json: { email: client.email, password: DEFAULT_PASSWORD },
    });
    assert.equal(oldLoginRes.status, 401);

    const newCookie = await loginAs(client.email, newPassword);
    const meAfterChange = await expectData(await api('/auth/me', newCookie));
    assert.equal(meAfterChange.user.u_id, client.u_id);

    // Keep unused cookie referenced cleanly
    assert.ok(provInvCookie);
  });
});
