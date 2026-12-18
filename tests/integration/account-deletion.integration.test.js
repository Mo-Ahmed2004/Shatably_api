import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  AdminRole,
  ContractStatus,
  MilestoneStatus,
  PaymentStatus,
  ProviderDocStatus,
  UserStatus,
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

const TEST_EMAIL_DOMAIN = '@acct-del.test.shatably.local';

let env;

before(async () => {
  env = await startCrossDomainEnv(TEST_EMAIL_DOMAIN);
});

after(async () => {
  if (env) await env.stop();
});

describe('Account Deletion Integration (DELETE /api/v1/users/me + PostgreSQL)', () => {
  it('enforces auth, role, status, and password confirmation guards', async () => {
    const { api, seedUser, loginAs, prisma } = env;

    const admin = await seedUser('guard-admin', '+201099200001', {
      admin: { create: { role: AdminRole.MODERATOR } },
    });
    const client = await seedUser('guard-client', '+201099200002', {
      client: { create: {} },
    });

    const adminCookie = await loginAs(admin.email);
    const clientCookie = await loginAs(client.email);

    // Unauthenticated -> 401
    const unauthRes = await api('/users/me', '', {
      method: 'DELETE',
      json: { password: DEFAULT_PASSWORD },
    });
    assert.equal(unauthRes.status, 401);

    // Admin cannot use self-service delete -> 403
    const adminRes = await api('/users/me', adminCookie, {
      method: 'DELETE',
      json: { password: DEFAULT_PASSWORD },
    });
    assert.equal(adminRes.status, 403);

    // Missing password -> 400
    const missingPwdRes = await api('/users/me', clientCookie, {
      method: 'DELETE',
      json: {},
    });
    assert.equal(missingPwdRes.status, 400);

    // Wrong password -> 401
    const wrongPwdRes = await api('/users/me', clientCookie, {
      method: 'DELETE',
      json: { password: 'WrongPassword1!' },
    });
    assert.equal(wrongPwdRes.status, 401);

    // Suspended account -> 403
    await prisma.user.update({
      where: { u_id: client.u_id },
      data: { status: UserStatus.SUSPENDED },
    });
    const suspendedRes = await api('/users/me', clientCookie, {
      method: 'DELETE',
      json: { password: DEFAULT_PASSWORD },
    });
    assert.equal(suspendedRes.status, 403);

    // Both accounts still exist in DB
    assert.ok(await prisma.user.findUnique({ where: { u_id: admin.u_id } }));
    assert.ok(await prisma.user.findUnique({ where: { u_id: client.u_id } }));
  });

  it('blocks deletion during active contracts and due payments, then hard-deletes settled client and provider accounts cleanly', async () => {
    const { api, expectData, seedUser, loginAs, prisma, fakeStorage } = env;

    const moderator = await seedUser('flow-mod', '+201099200011', {
      admin: { create: { role: AdminRole.MODERATOR } },
    });
    const modCookie = await loginAs(moderator.email);

    // 1. Sign up fresh client and worker provider
    const clientSignupRes = await api('/auth/signup/client', '', {
      method: 'POST',
      json: {
        fname: 'Nour',
        lname: 'Client',
        email: `flow-client${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201099200012',
        password: DEFAULT_PASSWORD,
        city: 'Cairo',
      },
    });
    const { user: client } = await expectData(clientSignupRes, 201);
    const clientCookie = toCookieHeader(clientSignupRes);

    const providerSignupRes = await api('/auth/signup/provider', '', {
      method: 'POST',
      json: {
        provider_type: 'worker',
        fname: 'Tarek',
        lname: 'Provider',
        email: `flow-provider${TEST_EMAIL_DOMAIN}`,
        phone_num: '+201099200013',
        password: DEFAULT_PASSWORD,
        city: 'Cairo',
        description: 'Certified electrician',
        trades: [trade_types.ELECTRICAL],
        hourly_rate: 150,
      },
    });
    const { user: provider } = await expectData(providerSignupRes, 201);
    const providerCookie = toCookieHeader(providerSignupRes);

    // 2. Provider uploads verification doc -> moderator approves
    const docForm = new FormData();
    docForm.append('docs', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'license.pdf');
    await expectData(
      await api('/providers/me/docs', providerCookie, { method: 'POST', formData: docForm }),
      201
    );
    await expectData(
      await api(`/providers/${provider.u_id}/doc-status`, modCookie, {
        method: 'PATCH',
        json: { status: ProviderDocStatus.APPROVED },
      })
    );

    // 3. Client creates a post with a photo
    const postForm = new FormData();
    postForm.append('title', 'Kitchen rewiring');
    postForm.append('property_type', 'Apartment');
    postForm.append('location', 'Cairo');
    postForm.append('budget', '5000');
    postForm.append('trades', JSON.stringify([{ type: trade_types.ELECTRICAL, count: 1 }]));
    postForm.append('photos', new Blob([PNG_BYTES], { type: 'image/png' }), 'kitchen.png');

    const { post } = await expectData(
      await api('/posts', clientCookie, { method: 'POST', formData: postForm }),
      201
    );

    // 4. Open a chat and exchange a message
    const { chat } = await expectData(
      await api('/chats', clientCookie, {
        method: 'POST',
        json: { provider_id: provider.u_id },
      }),
      201
    );
    await expectData(
      await api(`/chats/${chat.chat_id}/messages`, clientCookie, {
        method: 'POST',
        json: { content: 'Hello, ready for the wiring job?' },
      }),
      201
    );

    // 5. Provider applies -> client accepts -> ACTIVE contract
    const { application } = await expectData(
      await api(`/posts/${post.post_id}/applications`, providerCookie, {
        method: 'POST',
        json: {
          bid: 5000,
          start_date: inDays(2),
          duration: '1 week',
          milestones: [{ title: 'Full rewiring', amount: 5000, due_date: inDays(7) }],
        },
      }),
      201
    );
    const accepted = await expectData(
      await api(`/applications/${application.app_id}/status`, clientCookie, {
        method: 'PATCH',
        json: { status: 'ACCEPTED' },
      })
    );
    const contractId = accepted.application.contract.c_id;
    const milestoneId = application.milestones[0].m_id;

    // Both client and provider are blocked (409) while the contract is ACTIVE
    const clientActiveRes = await api('/users/me', clientCookie, {
      method: 'DELETE',
      json: { password: DEFAULT_PASSWORD },
    });
    assert.equal(clientActiveRes.status, 409);

    const providerActiveRes = await api('/users/me', providerCookie, {
      method: 'DELETE',
      json: { password: DEFAULT_PASSWORD },
    });
    assert.equal(providerActiveRes.status, 409);

    // 6. Complete milestone -> contract COMPLETED, payment UNPAID
    const msPath = `/contracts/${contractId}/milestones/${milestoneId}/status`;
    await expectData(
      await api(msPath, providerCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.SUBMITTED },
      })
    );
    const msDone = await expectData(
      await api(msPath, clientCookie, {
        method: 'PATCH',
        json: { status: MilestoneStatus.COMPLETED },
      })
    );
    assert.equal(msDone.contract.status, ContractStatus.COMPLETED);
    const paymentId = msDone.milestone.payment.p_id;

    // Both client and provider are blocked (409) while payment is UNPAID
    assert.equal(
      (
        await api('/users/me', clientCookie, {
          method: 'DELETE',
          json: { password: DEFAULT_PASSWORD },
        })
      ).status,
      409
    );
    assert.equal(
      (
        await api('/users/me', providerCookie, {
          method: 'DELETE',
          json: { password: DEFAULT_PASSWORD },
        })
      ).status,
      409
    );

    // Client uploads payment proof -> PENDING_VERIFICATION (still due -> 409)
    const proofForm = new FormData();
    proofForm.append('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'receipt.png');
    await expectData(
      await api(`/payments/${paymentId}/verification`, clientCookie, {
        method: 'POST',
        formData: proofForm,
      })
    );
    assert.equal(
      (
        await api('/users/me', clientCookie, {
          method: 'DELETE',
          json: { password: DEFAULT_PASSWORD },
        })
      ).status,
      409
    );

    // Moderator approves payment -> COMPLETED
    await expectData(
      await api(`/payments/${paymentId}/status`, modCookie, {
        method: 'PATCH',
        json: { status: PaymentStatus.COMPLETED },
      })
    );

    // 7. Client reviews contract (avg_rating = 5) & provider adds portfolio with image
    await expectData(
      await api(`/contracts/${contractId}/review`, clientCookie, {
        method: 'POST',
        json: { rating: 5, comment: 'Great work' },
      }),
      201
    );
    const portForm = new FormData();
    portForm.append('contract_id', contractId);
    portForm.append('title', 'Kitchen Rewiring Project');
    portForm.append('images', new Blob([PNG_BYTES], { type: 'image/png' }), 'done.png');
    const { item: portfolioItem } = await expectData(
      await api('/providers/me/portfolio', providerCookie, {
        method: 'POST',
        formData: portForm,
      }),
      201
    );

    const providerBefore = await prisma.provider.findUnique({ where: { u_id: provider.u_id } });
    assert.equal(Number(providerBefore.avg_rating), 5);

    // Capture stored file keys before deletion
    const postPhotoKeys = [...fakeStorage.store.keys()].filter((k) =>
      k.includes('/post-photos/')
    );
    const portfolioKeys = [...fakeStorage.store.keys()].filter((k) =>
      k.includes('/portfolio/')
    );
    const paymentProofKeys = [...fakeStorage.store.keys()].filter((k) =>
      k.includes('/payment-proofs/')
    );
    const providerDocKeys = [...fakeStorage.store.keys()].filter((k) =>
      k.includes('/provider-docs/')
    );
    assert.equal(postPhotoKeys.length, 1);
    assert.equal(portfolioKeys.length, 1);
    assert.equal(paymentProofKeys.length, 1);
    assert.equal(providerDocKeys.length, 1);

    // 8. Client deletes their account -> 204 + cookies cleared
    const deleteClientRes = await api('/users/me', clientCookie, {
      method: 'DELETE',
      json: { password: DEFAULT_PASSWORD },
    });
    assert.equal(deleteClientRes.status, 204);
    const clearedClientCookies = deleteClientRes.headers.getSetCookie().join('; ');
    assert.match(clearedClientCookies, /accessToken=;/);
    assert.match(clearedClientCookies, /refreshToken=;/);

    // Client and all dependent records are completely removed from PostgreSQL
    assert.equal(await prisma.user.findUnique({ where: { u_id: client.u_id } }), null);
    assert.equal(await prisma.client.findUnique({ where: { u_id: client.u_id } }), null);
    assert.equal(await prisma.jobPost.findUnique({ where: { post_id: post.post_id } }), null);
    assert.equal(
      await prisma.jobApplication.findUnique({ where: { app_id: application.app_id } }),
      null
    );
    assert.equal(await prisma.contract.findUnique({ where: { c_id: contractId } }), null);
    assert.equal(await prisma.milestone.findUnique({ where: { m_id: milestoneId } }), null);
    assert.equal(await prisma.payment.findUnique({ where: { p_id: paymentId } }), null);
    assert.equal(
      await prisma.portfolioItem.findUnique({ where: { pid: portfolioItem.pid } }),
      null
    );
    assert.equal(
      await prisma.refreshToken.count({ where: { user_id: client.u_id } }),
      0
    );

    // Provider still exists and avg_rating was recomputed to null
    const providerAfterClientDel = await prisma.provider.findUnique({
      where: { u_id: provider.u_id },
    });
    assert.ok(providerAfterClientDel);
    assert.equal(providerAfterClientDel.avg_rating, null);

    // Stored files for client's post, portfolio, and payment proof are removed; provider doc remains
    for (const k of [...postPhotoKeys, ...portfolioKeys, ...paymentProofKeys]) {
      assert.equal(fakeStorage.store.has(k), false, `Expected ${k} to be deleted from storage`);
    }
    assert.equal(fakeStorage.store.has(providerDocKeys[0]), true);

    // Chat stays open in read-only closed state for the provider; sending a message returns 409
    const chatAfterClientDel = await prisma.chat.findUnique({
      where: { chat_id: chat.chat_id },
    });
    assert.ok(chatAfterClientDel);
    assert.equal(chatAfterClientDel.client_id, null);
    assert.equal(chatAfterClientDel.provider_id, provider.u_id);

    const sendClosedRes = await api(`/chats/${chat.chat_id}/messages`, providerCookie, {
      method: 'POST',
      json: { content: 'Are you still there?' },
    });
    assert.equal(sendClosedRes.status, 409);

    // Deleted client cannot log in anymore
    const reloginRes = await api('/auth/login', '', {
      method: 'POST',
      json: { email: client.email, password: DEFAULT_PASSWORD },
    });
    assert.equal(reloginRes.status, 401);

    // 9. Provider deletes their account -> 204 + cookies cleared + orphan chat & docs removed
    const deleteProviderRes = await api('/users/me', providerCookie, {
      method: 'DELETE',
      json: { password: DEFAULT_PASSWORD },
    });
    assert.equal(deleteProviderRes.status, 204);
    const clearedProvCookies = deleteProviderRes.headers.getSetCookie().join('; ');
    assert.match(clearedProvCookies, /accessToken=;/);
    assert.match(clearedProvCookies, /refreshToken=;/);

    assert.equal(await prisma.user.findUnique({ where: { u_id: provider.u_id } }), null);
    assert.equal(await prisma.provider.findUnique({ where: { u_id: provider.u_id } }), null);
    assert.equal(await prisma.worker.findUnique({ where: { provider_id: provider.u_id } }), null);
    assert.equal(
      await prisma.providerVerificationDoc.count({ where: { provider_id: provider.u_id } }),
      0
    );
    assert.equal(await prisma.chat.findUnique({ where: { chat_id: chat.chat_id } }), null);
    assert.equal(fakeStorage.store.has(providerDocKeys[0]), false);
  });
});
