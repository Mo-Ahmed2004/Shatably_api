import { execFile } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PutObjectCommand } from '@aws-sdk/client-s3';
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
  ReviewStatus,
  UserStatus,
  trade_types,
} from '@prisma/client';
import prisma, { disconnectDB } from '../src/config/DBconnection.js';
import { s3Client, BUCKETS } from '../src/config/storage.js';
import { PLATFORM_FEE_PERCENT, STORAGE } from '../src/utils/constants.js';
import { totalAmount } from '../src/utils/money.js';
import { hashPassword } from '../src/utils/password.js';
import { deleteFiles } from '../src/utils/storage.js';
import logger from '../src/utils/logger.js';

const sampleLogger = logger.child({ layer: 'seed', module: 'sample-data' });

const DEFAULT_SAMPLE_PASSWORD = process.env.SEED_SAMPLE_PASSWORD || 'Shatably@2026';

const execFileAsync = promisify(execFile);

const ASSET_FILES = {
  receipt: new URL('./seed-assets/payment-receipt.jpg', import.meta.url),
  providerDoc: new URL('./seed-assets/provider-doc.jpg', import.meta.url),
  renderCertsScript: new URL('./seed-assets/render-certs.ps1', import.meta.url),
  renderReceiptsScript: new URL('./seed-assets/render-receipts.ps1', import.meta.url),
  postPhotos: [
    new URL('./seed-assets/post-photo-1.jpg', import.meta.url),
    new URL('./seed-assets/post-photo-2.jpg', import.meta.url),
    new URL('./seed-assets/post-photo-3.jpg', import.meta.url),
  ],
  portfolioPhotos: [
    new URL('./seed-assets/portfolio-living.jpg', import.meta.url),
    new URL('./seed-assets/portfolio-kitchen.jpg', import.meta.url),
    new URL('./seed-assets/portfolio-bathroom.jpg', import.meta.url),
    new URL('./seed-assets/portfolio-bedroom.jpg', import.meta.url),
  ],
};

const formatReceiptAmount = (milestoneAmount, feePercent) => {
  const num = Number(totalAmount(milestoneAmount, feePercent));
  return Number.isInteger(num)
    ? num.toLocaleString('en-US')
    : num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const makeInstaPayHandle = (fname, lname) => {
  const slug = `${fname}.${lname}`.toLowerCase().replace(/[^a-z0-9.]/g, '');
  return `${slug}@instapay.demo`;
};

const isStorageConfigured = () =>
  Boolean(
    process.env.AWS_ENDPOINT_URL_S3 &&
      process.env.AWS_ACCESS_KEY_ID &&
      process.env.AWS_SECRET_ACCESS_KEY &&
      BUCKETS.public &&
      BUCKETS.private
  );

// Stamps each provider's name onto the Egypt Master Craftsman certificate template
const renderProviderCertBuffers = async (providerNames, fallbackBuf) => {
  const uniqueNames = [...new Set(providerNames.filter(Boolean))];
  const map = new Map();
  if (uniqueNames.length === 0) return map;

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'shatably-certs-'));
  try {
    const manifest = uniqueNames.map((name, i) => ({
      name,
      outPath: path.join(tmpDir, `cert-${i}.jpg`),
    }));
    const manifestPath = path.join(tmpDir, 'manifest.json');
    await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

    await execFileAsync('powershell', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      fileURLToPath(ASSET_FILES.renderCertsScript),
      '-TemplatePath',
      fileURLToPath(ASSET_FILES.providerDoc),
      '-ManifestPath',
      manifestPath,
    ]);

    await Promise.all(
      manifest.map(async ({ name, outPath }) => {
        map.set(name, await readFile(outPath));
      })
    );
  } catch (err) {
    sampleLogger.warn(
      { err: { message: err.message } },
      'Could not render personalized provider certificates; falling back to base template'
    );
    for (const name of uniqueNames) map.set(name, fallbackBuf);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  return map;
};

// Stamps each payment's client, provider, and exact EGP total onto the InstaPay receipt template
const renderPaymentReceiptBuffers = async (paymentProofs, fallbackBuf) => {
  const map = new Map();
  if (paymentProofs.length === 0) return map;

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'shatably-receipts-'));
  try {
    const manifest = paymentProofs.map((item, i) => ({
      amountText: item.amountText,
      clientName: item.clientName,
      clientHandle: item.clientHandle,
      providerName: item.providerName,
      accountRef: item.accountRef,
      outPath: path.join(tmpDir, `receipt-${i}.jpg`),
      key: item.key,
    }));
    const manifestPath = path.join(tmpDir, 'manifest.json');
    await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

    await execFileAsync('powershell', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      fileURLToPath(ASSET_FILES.renderReceiptsScript),
      '-TemplatePath',
      fileURLToPath(ASSET_FILES.receipt),
      '-ManifestPath',
      manifestPath,
    ]);

    await Promise.all(
      manifest.map(async ({ key, outPath }) => {
        map.set(key, await readFile(outPath));
      })
    );
  } catch (err) {
    sampleLogger.warn(
      { err: { message: err.message } },
      'Could not render personalized payment receipts; falling back to base template'
    );
    for (const item of paymentProofs) map.set(item.key, fallbackBuf);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  return map;
};

const uploadSampleObjects = async ({
  postPhotoKeys = [],
  portfolioImageKeys = [],
  providerDocs = [], // [{ key, providerName }]
  paymentProofs = [], // [{ key, amountText, clientName, clientHandle, providerName, accountRef }]
}) => {
  if (!isStorageConfigured()) {
    sampleLogger.warn('Storage env vars not configured; skipping S3 sample file uploads');
    return { uploaded: 0, skipped: true };
  }

  const [baseReceiptBuf, baseProviderDocBuf, postPhotoBufs, portfolioPhotoBufs] = await Promise.all([
    readFile(ASSET_FILES.receipt),
    readFile(ASSET_FILES.providerDoc),
    Promise.all(ASSET_FILES.postPhotos.map((url) => readFile(url))),
    Promise.all(ASSET_FILES.portfolioPhotos.map((url) => readFile(url))),
  ]);

  const [certByProviderName, receiptByKey] = await Promise.all([
    renderProviderCertBuffers(
      providerDocs.map((d) => d.providerName),
      baseProviderDocBuf
    ),
    renderPaymentReceiptBuffers(paymentProofs, baseReceiptBuf),
  ]);

  const tasks = [
    ...postPhotoKeys.map((Key, i) => ({
      Bucket: BUCKETS.public,
      Key,
      Body: postPhotoBufs[i % postPhotoBufs.length],
    })),
    ...portfolioImageKeys.map((Key, i) => ({
      Bucket: BUCKETS.public,
      Key,
      Body: portfolioPhotoBufs[i % portfolioPhotoBufs.length],
    })),
    ...providerDocs.map(({ key: Key, providerName }) => ({
      Bucket: BUCKETS.private,
      Key,
      Body: certByProviderName.get(providerName) ?? baseProviderDocBuf,
    })),
    ...paymentProofs.map(({ key: Key }) => ({
      Bucket: BUCKETS.private,
      Key,
      Body: receiptByKey.get(Key) ?? baseReceiptBuf,
    })),
  ];

  const concurrency = 12;
  let nextIdx = 0;
  let uploaded = 0;

  const worker = async () => {
    while (nextIdx < tasks.length) {
      const task = tasks[nextIdx];
      nextIdx += 1;
      await s3Client.send(
        new PutObjectCommand({
          Bucket: task.Bucket,
          Key: task.Key,
          Body: task.Body,
          ContentType: 'image/jpeg',
        })
      );
      uploaded += 1;
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
  sampleLogger.info(
    {
      uploaded,
      personalizedCerts: certByProviderName.size,
      personalizedReceipts: receiptByKey.size,
    },
    'Sample images uploaded to object storage'
  );
  return {
    uploaded,
    personalizedCerts: certByProviderName.size,
    personalizedReceipts: receiptByKey.size,
    skipped: false,
  };
};

// ==========================================
// RANDOM & DATE HELPERS
// ==========================================
const pick = (arr) => arr[randomInt(0, arr.length)];

const pickMany = (arr, count) => {
  const pool = [...arr];
  const out = [];
  const take = Math.min(count, pool.length);
  for (let i = 0; i < take; i += 1) {
    const idx = randomInt(0, pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
};

const randBetween = (min, max) => randomInt(min, max + 1);

const roundTo = (value, step) => Math.round(value / step) * step;

const daysAgo = (days) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d;
};

const daysFromNow = (days) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d;
};

const dateOnly = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

// Collision-free random Egyptian mobile numbers matching /^\+201[0125][0-9]{8}$/
const EGYPT_PREFIXES = ['0', '1', '2', '5'];
const usedPhones = new Set();
const randomEgyptianPhone = () => {
  while (true) {
    const carrier = pick(EGYPT_PREFIXES);
    let rest = '';
    for (let i = 0; i < 8; i += 1) {
      rest += String(randomInt(0, 10));
    }
    const phone = `+201${carrier}${rest}`;
    if (!usedPhones.has(phone)) {
      usedPhones.add(phone);
      return phone;
    }
  }
};

// ==========================================
// EGYPTIAN LOCATIONS
// ==========================================
const EGYPT_LOCATIONS = [
  { city: 'Cairo', area: 'New Cairo (Fifth Settlement)', street: '90th Street North' },
  { city: 'Cairo', area: 'Nasr City', street: 'Abbas El Akkad Street' },
  { city: 'Cairo', area: 'Maadi', street: 'Road 9, Degla' },
  { city: 'Cairo', area: 'Heliopolis', street: 'El Merghany Street' },
  { city: 'Cairo', area: 'Zamalek', street: '26th of July Corridor' },
  { city: 'Cairo', area: 'Shorouk City', street: 'El Sadat Axis' },
  { city: 'Cairo', area: 'Mokattam', street: 'Street 9, Uptown' },
  { city: 'Cairo', area: 'Rehab City', street: 'Group 114, Gate 6' },
  { city: 'Cairo', area: 'New Administrative Capital', street: 'R7 Residential District' },
  { city: 'Giza', area: 'Sheikh Zayed', street: 'El Nozha Street, District 8' },
  { city: 'Giza', area: '6th of October', street: 'El Hosary Square, District 4' },
  { city: 'Giza', area: 'Dokki', street: 'Mossadek Street' },
  { city: 'Giza', area: 'Mohandessin', street: 'Gameat El Dowal El Arabeya' },
  { city: 'Giza', area: 'Hadayek Al Ahram', street: 'Gate 2, Area G' },
  { city: 'Giza', area: 'Haram', street: 'El Haram Street, Talbia' },
  { city: 'Alexandria', area: 'Smouha', street: 'Fawzy Moaz Street' },
  { city: 'Alexandria', area: 'Gleem', street: 'El Corniche Road' },
  { city: 'Alexandria', area: 'Sidi Gaber', street: 'Mostafa Kamel Avenue' },
  { city: 'Alexandria', area: 'Sporting', street: 'Port Said Street' },
  { city: 'Alexandria', area: 'San Stefano', street: 'El Geish Road' },
  { city: 'Alexandria', area: 'Miami', street: 'Khalid Ibn El Walid Street' },
  { city: 'Mansoura', area: 'Toriel', street: 'El Gomhouria Street' },
  { city: 'Mansoura', area: 'Hay El Gamaa', street: 'Gehan Street' },
  { city: 'Mansoura', area: 'El Mashaya', street: 'El Mashaya El Soflia' },
  { city: 'Tanta', area: 'El Bahr', street: 'El Bahr Street' },
  { city: 'Tanta', area: 'Said Street', street: 'Said Street Extension' },
  { city: 'Ismailia', area: 'El Sheikh Zayed', street: 'Shebin El Kom Street' },
  { city: 'Ismailia', area: 'El Sultan Hussein', street: 'Sultan Hussein Street' },
  { city: 'Zagazig', area: 'El Kawmia', street: 'El Kawmia Square' },
  { city: 'Hurghada', area: 'El Kawthar', street: 'El Kawthar Main Road' },
  { city: 'Hurghada', area: 'El Gouna', street: 'Abu Tig Marina Road' },
  { city: 'Assiut', area: 'El Gomhouria', street: 'El Gomhouria Street' },
  { city: 'Suez', area: 'Port Tawfik', street: 'El Shohada Street' },
];

// ==========================================
// EGYPTIAN PEOPLE & COMPANIES
// ==========================================
const MODERATORS = [
  { fname: 'Khaled', lname: 'Mansour', email: 'khaled.mansour@shatably.eg', loc: 0 },
  { fname: 'Mona', lname: 'El-Shazly', email: 'mona.elshazly@shatably.eg', loc: 15 },
];

const CLIENTS = [
  { fname: 'Ahmed', lname: 'El-Masry', loc: 0, lang: 'ar' },
  { fname: 'Mariam', lname: 'Abdelrahman', loc: 1, lang: 'en' },
  { fname: 'Omar', lname: 'Farouk', loc: 2, lang: 'ar' },
  { fname: 'Sara', lname: 'Hassan', loc: 3, lang: 'en' },
  { fname: 'Youssef', lname: 'Ibrahim', loc: 4, lang: 'en' },
  { fname: 'Nourhan', lname: 'Fouad', loc: 5, lang: 'ar' },
  { fname: 'Karim', lname: 'Nabil', loc: 6, lang: 'ar' },
  { fname: 'Salma', lname: 'Hesham', loc: 7, lang: 'en' },
  { fname: 'Tarek', lname: 'El-Gendy', loc: 8, lang: 'ar' },
  { fname: 'Yasmin', lname: 'Taha', loc: 9, lang: 'en' },
  { fname: 'Mostafa', lname: 'Kamel', loc: 10, lang: 'ar' },
  { fname: 'Dina', lname: 'Rashad', loc: 11, lang: 'ar' },
  { fname: 'Sherif', lname: 'Metwally', loc: 12, lang: 'en' },
  { fname: 'Rana', lname: 'Samir', loc: 15, lang: 'ar' },
  { fname: 'Amr', lname: 'Khaled', loc: 16, lang: 'en' },
  { fname: 'Aya', lname: 'Gamal', loc: 17, lang: 'ar' },
  { fname: 'Hassan', lname: 'Soliman', loc: 21, lang: 'ar' },
  { fname: 'Heba', lname: 'Zaki', loc: 24, lang: 'ar' },
  { fname: 'Ziad', lname: 'Badr', loc: 26, lang: 'ar' },
  { fname: 'Laila', lname: 'Ashraf', loc: 29, lang: 'en' }, // Suspended account for admin moderation view
];

const WORKER_PROFILES = [
  {
    fname: 'Mahmoud',
    lname: 'Abdelaziz',
    trades: [trade_types.PLUMBING, trade_types.TILING],
    rate: 250,
    exp: '12 years installing concealed mixers, drainage lines, and bathroom waterproofing across Cairo.',
    avail: 'Sat - Thu, 8:00 AM - 6:00 PM',
    desc: 'Master plumber specializing in full apartment piping, Grohe concealed systems, and leak diagnostics.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 1,
  },
  {
    fname: 'Ashraf',
    lname: 'El-Sayed',
    trades: [trade_types.ELECTRICAL, trade_types.SMART_HOME],
    rate: 320,
    exp: '10 years in residential wiring, distribution panels, KNX lighting, and intercom setups.',
    avail: 'Sat - Wed, 9:00 AM - 7:00 PM',
    desc: 'Licensed electrician delivering safe Schneider panel installations and smart lighting automation.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 0,
  },
  {
    fname: 'Ragab',
    lname: 'Awad',
    trades: [trade_types.PAINTING, trade_types.PLASTERING],
    rate: 200,
    exp: '14 years doing interior putty, Jotun Fenomastic painting, and decorative stucco.',
    avail: 'Daily except Friday, 8:00 AM - 5:00 PM',
    desc: 'Experienced painter focused on clean edges, damp-wall treatment, and smooth matte finishes.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 2,
  },
  {
    fname: 'Hamdy',
    lname: 'El-Khouly',
    trades: [trade_types.CARPENTRY, trade_types.FLOORING],
    rate: 280,
    exp: '11 years crafting solid wood doors, HDF parquet flooring, and built-in wardrobes.',
    avail: 'Sat - Thu, 9:00 AM - 6:00 PM',
    desc: 'Precision carpenter for custom dressing rooms, kitchen cabinets, and wooden flooring.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 10,
  },
  {
    fname: 'Emad',
    lname: 'Shaban',
    trades: [trade_types.TILING, trade_types.MARBLE_GRANITE],
    rate: 260,
    exp: '9 years installing porcelain slabs, laser-leveled ceramic tiles, and marble staircases.',
    avail: 'Sat - Thu, 8:00 AM - 5:30 PM',
    desc: 'Porcelain and marble specialist with laser leveling equipment for zero-lippage installations.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 9,
  },
  {
    fname: 'Sayed',
    lname: 'Barakat',
    trades: [trade_types.PLASTERING, trade_types.GYPSUM_BOARD],
    rate: 210,
    exp: '13 years executing wall leveling, hidden-LED gypsum ceilings, and partition walls.',
    avail: 'Sat - Thu, 8:00 AM - 6:00 PM',
    desc: 'Specialist in Knauf gypsum board ceilings, magnetic track channels, and crisp plastering.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 3,
  },
  {
    fname: 'Wael',
    lname: 'Gaber',
    trades: [trade_types.ALUMETAL, trade_types.GLASS_MIRRORS],
    rate: 300,
    exp: '8 years fabricating PS and Jumbo aluminum windows, double glazing, and shower cabins.',
    avail: 'Sun - Thu, 10:00 AM - 7:00 PM',
    desc: 'Aluminum and tempered glass technician providing acoustic insulation and custom mirrors.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 15,
  },
  {
    fname: 'Ramy',
    lname: 'Nassar',
    trades: [trade_types.HVAC, trade_types.ELECTRICAL],
    rate: 350,
    exp: '9 years installing concealed ducted ACs, copper piping, and VRF maintenance.',
    avail: 'Sat - Thu, 9:00 AM - 8:00 PM',
    desc: 'Certified HVAC engineer handling split and concealed duct air conditioning systems.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 16,
  },
  {
    fname: 'Fathy',
    lname: 'Morsy',
    trades: [trade_types.IRONWORK, trade_types.ALUMETAL],
    rate: 240,
    exp: '15 years building wrought-iron security gates, balcony railings, and pergolas.',
    avail: 'Sat - Thu, 8:00 AM - 5:00 PM',
    desc: 'Custom metalworker delivering powder-coated iron doors, stair railings, and garden pergolas.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 14,
  },
  {
    fname: 'Hany',
    lname: 'Sabry',
    trades: [trade_types.MARBLE_GRANITE, trade_types.TILING],
    rate: 290,
    exp: '10 years polishing Carrara marble, installing kitchen quartz countertops, and cladding.',
    avail: 'Sat - Thu, 8:30 AM - 5:30 PM',
    desc: 'Marble craftsman experienced with Egyptian and imported granite, waterjet inlays, and sealing.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 12,
  },
  {
    fname: 'Nadia',
    lname: 'Karam',
    trades: [trade_types.INTERIOR_DESIGN, trade_types.PAINTING],
    rate: 450,
    exp: '7 years producing 3D interior renders, furniture layouts, and color palette supervision.',
    avail: 'Sun - Thu, 10:00 AM - 6:00 PM',
    desc: 'Interior architect blending warm modern aesthetics with practical Egyptian apartment layouts.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 4,
  },
  {
    fname: 'Sameh',
    lname: 'Rizk',
    trades: [trade_types.GLASS_MIRRORS, trade_types.INTERIOR_DESIGN],
    rate: 270,
    exp: '8 years installing frameless shower enclosures, LED backlit mirrors, and glass partitions.',
    avail: 'Sat - Wed, 9:00 AM - 6:00 PM',
    desc: 'Tempered glass installer delivering clean silicone sealing and custom office partitions.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 18,
  },
  {
    fname: 'Eslam',
    lname: 'Darwish',
    trades: [trade_types.FLOORING, trade_types.CARPENTRY],
    rate: 265,
    exp: '9 years laying SPC vinyl, engineered oak parquet, and waterproof outdoor decking.',
    avail: 'Sat - Thu, 9:00 AM - 6:00 PM',
    desc: 'Flooring specialist focused on subfloor leveling, skirting finishes, and HDF repairs.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 21,
  },
  {
    fname: 'Ayman',
    lname: 'Shehata',
    trades: [trade_types.LANDSCAPING, trade_types.PLUMBING],
    rate: 230,
    exp: '11 years designing villa gardens, drip irrigation networks, and interlock walkways.',
    avail: 'Sat - Thu, 7:30 AM - 4:30 PM',
    desc: 'Garden and irrigation technician specializing in native Egyptian plants and outdoor lighting.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 30,
  },
  // Pending verification workers (admin review queue)
  {
    fname: 'Gamal',
    lname: 'Abdelnasser',
    trades: [trade_types.PLUMBING],
    rate: 220,
    exp: '6 years handling residential plumbing repairs and booster pump setups.',
    avail: 'Sat - Thu, 9:00 AM - 6:00 PM',
    desc: 'Reliable plumber available for bathroom renovations and water heater installations.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 24,
  },
  {
    fname: 'Alaa',
    lname: 'El-Deeb',
    trades: [trade_types.SMART_HOME, trade_types.ELECTRICAL],
    rate: 380,
    exp: '5 years integrating smart locks, CCTV cameras, and Zigbee curtains.',
    avail: 'Sun - Thu, 10:00 AM - 7:00 PM',
    desc: 'Smart home technician upgrading apartments with voice-controlled lighting and security.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 22,
  },
  {
    fname: 'Bassem',
    lname: 'Hegazy',
    trades: [trade_types.GYPSUM_BOARD, trade_types.PAINTING],
    rate: 215,
    exp: '7 years installing modern shadow-gap ceilings and accent wall textures.',
    avail: 'Sat - Thu, 8:30 AM - 5:30 PM',
    desc: 'Gypsum board and painting craftsman delivering clean finishing for new apartments.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 27,
  },
  {
    fname: 'Reda',
    lname: 'Tawfik',
    trades: [trade_types.CARPENTRY],
    rate: 240,
    exp: '8 years repairing wooden doors, pergolas, and custom shelving units.',
    avail: 'Sat - Thu, 9:00 AM - 5:00 PM',
    desc: 'Neighborhood carpenter serving Zagazig and nearby Delta cities with fair pricing.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 28,
  },
  // Additional pending verification workers
  {
    fname: 'Walid',
    lname: 'El-Sawy',
    trades: [trade_types.TILING, trade_types.MARBLE_GRANITE],
    rate: 255,
    exp: '8 years installing ceramic walls, porcelain floors, and marble door thresholds.',
    avail: 'Sat - Thu, 8:30 AM - 5:30 PM',
    desc: 'Skilled tiler and marble technician serving Tanta and Gharbia residential projects.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 25,
    extraPending: true,
  },
  {
    fname: 'Taha',
    lname: 'Mansour',
    trades: [trade_types.HVAC, trade_types.ELECTRICAL],
    rate: 310,
    exp: '7 years servicing split ACs, concealed copper lines, and electrical breaker panels.',
    avail: 'Sat - Thu, 9:00 AM - 7:00 PM',
    desc: 'HVAC and electrical technician covering Maadi and New Cairo apartments.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 2,
    extraPending: true,
  },
  {
    fname: 'Moustafa',
    lname: 'Abdelhakeem',
    trades: [trade_types.ALUMETAL, trade_types.GLASS_MIRRORS],
    rate: 275,
    exp: '9 years fitting Jumbo aluminum sliding windows and tempered shower enclosures.',
    avail: 'Sun - Thu, 9:30 AM - 6:30 PM',
    desc: 'Aluminum and glass craftsman based in Alexandria offering soundproof window upgrades.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 15,
    extraPending: true,
  },
  {
    fname: 'Nasser',
    lname: 'El-Gammal',
    trades: [trade_types.LANDSCAPING, trade_types.FLOORING],
    rate: 235,
    exp: '10 years building garden walkways, drip irrigation lines, and outdoor wood decks.',
    avail: 'Sat - Thu, 8:00 AM - 5:00 PM',
    desc: 'Outdoor landscaping and decking specialist serving Sheikh Zayed and October villas.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 9,
    extraPending: true,
  },
  // Rejected verification workers
  {
    fname: 'Magdy',
    lname: 'Sadek',
    trades: [trade_types.IRONWORK],
    rate: 190,
    exp: '4 years welding gates and basic window grilles.',
    avail: 'Sat - Wed, 9:00 AM - 5:00 PM',
    desc: 'Ironwork welder offering balcony grilles and metal repairs across Suez.',
    docStatus: ProviderDocStatus.REJECTED,
    loc: 32,
  },
  {
    fname: 'Khaled',
    lname: 'Zidan',
    trades: [trade_types.PAINTING],
    rate: 180,
    exp: '5 years interior wall painting for residential rentals.',
    avail: 'Sat - Thu, 8:00 AM - 4:00 PM',
    desc: 'Apartment repainting and quick turnover touch-ups in Assiut.',
    docStatus: ProviderDocStatus.REJECTED,
    loc: 31,
    userStatus: UserStatus.BANNED, // Banned provider for admin moderation view
  },
];

const COMPANY_PROFILES = [
  {
    fname: 'Tamer',
    lname: 'El-Araby',
    companyName: 'Nile Craft Contracting',
    repTitle: 'Managing Director',
    foundAt: '2016-03-14',
    trades: [trade_types.INTERIOR_DESIGN, trade_types.PAINTING, trade_types.GYPSUM_BOARD],
    desc: 'Turnkey finishing company delivering residential apartments and clinics across New Cairo and Zayed.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 0,
  },
  {
    fname: 'Hazem',
    lname: 'Shawky',
    companyName: 'Al-Binaa Finishing Group',
    repTitle: 'Operations Lead',
    foundAt: '2014-09-01',
    trades: [trade_types.PLUMBING, trade_types.ELECTRICAL, trade_types.TILING],
    desc: 'Full MEP and wet-area contracting team with dedicated site engineers and warranty support.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 9,
  },
  {
    fname: 'Rania',
    lname: 'Abdelmalek',
    companyName: 'Masr Smart Living',
    repTitle: 'Technical Director',
    foundAt: '2019-05-20',
    trades: [trade_types.SMART_HOME, trade_types.ELECTRICAL, trade_types.HVAC],
    desc: 'Home automation and energy-efficient climate control firm serving luxury compounds.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 5,
  },
  {
    fname: 'Hesham',
    lname: 'Gouda',
    companyName: 'Alex Marble & Glass',
    repTitle: 'General Manager',
    foundAt: '2015-11-10',
    trades: [trade_types.MARBLE_GRANITE, trade_types.GLASS_MIRRORS, trade_types.ALUMETAL],
    desc: 'Alexandria-based stone fabrication, double-glazed aluminum, and shower enclosure contractor.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 15,
  },
  {
    fname: 'Nader',
    lname: 'Halim',
    companyName: 'Delta Woods & Floors',
    repTitle: 'Founder',
    foundAt: '2017-02-08',
    trades: [trade_types.CARPENTRY, trade_types.FLOORING, trade_types.INTERIOR_DESIGN],
    desc: 'Custom kitchens, solid wood doors, and European HDF flooring serving Cairo and Delta.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 21,
  },
  {
    fname: 'Ibrahim',
    lname: 'El-Naggar',
    companyName: 'Red Sea Outdoors & Steel',
    repTitle: 'Projects Manager',
    foundAt: '2018-07-12',
    trades: [trade_types.LANDSCAPING, trade_types.IRONWORK, trade_types.PLASTERING],
    desc: 'Villa landscaping, pergola steelwork, and exterior facade finishing in Hurghada and El Gouna.',
    docStatus: ProviderDocStatus.APPROVED,
    loc: 29,
  },
  // Pending verification companies
  {
    fname: 'Maged',
    lname: 'Fawzy',
    companyName: 'Heliopolis Gypsum & Paint',
    repTitle: 'Owner',
    foundAt: '2021-01-19',
    trades: [trade_types.GYPSUM_BOARD, trade_types.PAINTING],
    desc: 'Boutique ceiling and decorative wall team awaiting commercial registration approval.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 3,
  },
  {
    fname: 'Samy',
    lname: 'Abdelhady',
    companyName: 'Canal HVAC Solutions',
    repTitle: 'Engineering Lead',
    foundAt: '2020-08-25',
    trades: [trade_types.HVAC, trade_types.ALUMETAL],
    desc: 'Air conditioning ducting and thermal insulation contractor covering Ismailia and Suez.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 26,
  },
  {
    fname: 'Osama',
    lname: 'El-Refai',
    companyName: 'Cairo Interiors & Gypsum',
    repTitle: 'Managing Partner',
    foundAt: '2021-06-15',
    trades: [trade_types.INTERIOR_DESIGN, trade_types.GYPSUM_BOARD],
    desc: 'Interior architecture and gypsum board contracting studio in New Cairo.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 0,
    extraPending: true,
  },
  {
    fname: 'Adel',
    lname: 'Badawy',
    companyName: 'Alexandria Modern Plumbing',
    repTitle: 'Operations Manager',
    foundAt: '2019-10-03',
    trades: [trade_types.PLUMBING, trade_types.TILING],
    desc: 'Residential plumbing, waterproofing, and bathroom renovation contractor in Alexandria.',
    docStatus: ProviderDocStatus.PENDING,
    loc: 16,
    extraPending: true,
  },
];

// ==========================================
// JOB POST BLUEPRINTS (36 posts)
// 20 COMPLETED, 6 IN_PROGRESS, 2 CANCELLED (with terminated contracts), 6 OPEN, 2 BANNED
// ==========================================
const POST_BLUEPRINTS = [
  // --- 20 COMPLETED POSTS (each gets an accepted app, completed contract, milestones, paid payments, review, portfolio) ---
  {
    status: JobPostStatus.COMPLETED,
    title: 'Full Bathroom Plumbing Renewal in Nasr City',
    desc: 'Replace galvanized pipes with PPR lines, install two concealed mixers, and pressure-test before tiling.',
    type: 'Apartment',
    space: '160 m²',
    loc: 1,
    budget: 28000,
    trades: [{ type: trade_types.PLUMBING, count: 2 }, { type: trade_types.TILING, count: 1 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Complete Electrical Rewiring for Fifth Settlement Apartment',
    desc: 'Pull new El Sewedy cables, upgrade distribution board to Schneider breakers, and add AC lines.',
    type: 'Apartment',
    space: '210 m²',
    loc: 0,
    budget: 45000,
    trades: [{ type: trade_types.ELECTRICAL, count: 2 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Jotun Interior Painting for Maadi Family Apartment',
    desc: 'Three coats of putty, primer, and washable matte Jotun Fenomastic across reception and three bedrooms.',
    type: 'Apartment',
    space: '185 m²',
    loc: 2,
    budget: 34000,
    trades: [{ type: trade_types.PAINTING, count: 2 }, { type: trade_types.PLASTERING, count: 1 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Custom Solid Oak Doors and Wardrobes in 6th of October',
    desc: 'Fabricate and fit seven internal beechwood doors plus a walk-in dressing unit in the master suite.',
    type: 'Duplex',
    space: '280 m²',
    loc: 10,
    budget: 92000,
    trades: [{ type: trade_types.CARPENTRY, count: 2 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Laser-Leveled Porcelain Flooring in Sheikh Zayed Villa',
    desc: 'Install 60x120 cm matte porcelain slabs across the ground reception and open kitchen area.',
    type: 'Villa',
    space: '340 m²',
    loc: 9,
    budget: 68000,
    trades: [{ type: trade_types.TILING, count: 3 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Gypsum Board Ceilings with Magnetic Tracks in Heliopolis',
    desc: 'Install shadow-gap Knauf gypsum ceilings with recessed curtain boxes and magnetic track lighting slots.',
    type: 'Apartment',
    space: '175 m²',
    loc: 3,
    budget: 39000,
    trades: [{ type: trade_types.GYPSUM_BOARD, count: 2 }, { type: trade_types.ELECTRICAL, count: 1 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Acoustic Double-Glazed Aluminum Windows in Smouha',
    desc: 'Replace old balcony sliding doors with Jumbo double-glazed aluminum frames to reduce street noise.',
    type: 'Apartment',
    space: '150 m²',
    loc: 15,
    budget: 56000,
    trades: [{ type: trade_types.ALUMETAL, count: 2 }, { type: trade_types.GLASS_MIRRORS, count: 1 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Concealed Ducted AC Installation for Gleem Seafront Flat',
    desc: 'Route insulated copper lines, drainage, and linear diffusers for living room and two bedrooms.',
    type: 'Apartment',
    space: '190 m²',
    loc: 16,
    budget: 74000,
    trades: [{ type: trade_types.HVAC, count: 2 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Wrought-Iron Villa Security Gate & Balcony Railings',
    desc: 'Fabricate powder-coated steel main gate and modern horizontal terrace railings with anti-rust primer.',
    type: 'Townhouse',
    space: '260 m²',
    loc: 14,
    budget: 48000,
    trades: [{ type: trade_types.IRONWORK, count: 2 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Carrara Marble Stairs & Kitchen Countertop in Mohandessin',
    desc: 'Cut, install, and crystallize marble staircase steps plus a waterproof galaxy granite kitchen counter.',
    type: 'Duplex',
    space: '240 m²',
    loc: 12,
    budget: 82000,
    trades: [{ type: trade_types.MARBLE_GRANITE, count: 2 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: '3D Interior Design Concept for Zamalek Boutique Office',
    desc: 'Deliver full moodboards, AutoCAD lighting plan, and photorealistic 3D renders for a 130 m² office.',
    type: 'Office',
    space: '130 m²',
    loc: 4,
    budget: 42000,
    trades: [{ type: trade_types.INTERIOR_DESIGN, count: 1 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Frameless Tempered Glass Shower Cabins in Sporting',
    desc: 'Measure and mount two 10 mm tempered glass shower enclosures with matte black stainless hardware.',
    type: 'Apartment',
    space: '145 m²',
    loc: 18,
    budget: 24000,
    trades: [{ type: trade_types.GLASS_MIRRORS, count: 1 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Waterproof HDF Parquet Flooring in Mansoura Residence',
    desc: 'Level subfloor and install German AC5 oak-tone laminate flooring with matching PVC skirting.',
    type: 'Apartment',
    space: '165 m²',
    loc: 21,
    budget: 36000,
    trades: [{ type: trade_types.FLOORING, count: 2 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Garden Irrigation & Interlock Patio in El Gouna Villa',
    desc: 'Design and install automated drip irrigation, lawn turf, LED path lights, and stone walkway.',
    type: 'Villa',
    space: '390 m²',
    loc: 30,
    budget: 95000,
    trades: [{ type: trade_types.LANDSCAPING, count: 3 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Smart Lighting & Motorized Curtains in Shorouk City',
    desc: 'Install Zigbee wall switches, motorized sheer tracks, and smart digital entry lock with app setup.',
    type: 'Villa',
    space: '310 m²',
    loc: 5,
    budget: 64000,
    trades: [{ type: trade_types.SMART_HOME, count: 2 }, { type: trade_types.ELECTRICAL, count: 1 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Dental Clinic Turnkey Finishing in Mokattam',
    desc: 'Complete ceiling gypsum, antibacterial wall paint, medical lighting, and reception partition.',
    type: 'Clinic',
    space: '115 m²',
    loc: 6,
    budget: 140000,
    trades: [
      { type: trade_types.INTERIOR_DESIGN, count: 1 },
      { type: trade_types.GYPSUM_BOARD, count: 2 },
      { type: trade_types.PAINTING, count: 2 },
    ],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Plastering & Facade Repair for Rehab Townhouse',
    desc: 'Strip damaged cement plaster, apply bonding mesh, and smooth interior walls ready for primer.',
    type: 'Townhouse',
    space: '230 m²',
    loc: 7,
    budget: 31000,
    trades: [{ type: trade_types.PLASTERING, count: 2 }],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Kitchen & Guest Bathroom Renovation in New Capital R7',
    desc: 'Rough-in plumbing, floor waterproofing, ceramic wall cladding, and final sanitary fixture installation.',
    type: 'Apartment',
    space: '180 m²',
    loc: 8,
    budget: 58000,
    trades: [
      { type: trade_types.PLUMBING, count: 2 },
      { type: trade_types.TILING, count: 2 },
      { type: trade_types.ELECTRICAL, count: 1 },
    ],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Modern Reception Wall Cladding & Lighting in Dokki',
    desc: 'Combine fluted oak panels, LED strips, and marble TV backdrop for a classic Dokki living room.',
    type: 'Apartment',
    space: '200 m²',
    loc: 11,
    budget: 52000,
    trades: [
      { type: trade_types.CARPENTRY, count: 1 },
      { type: trade_types.MARBLE_GRANITE, count: 1 },
    ],
  },
  {
    status: JobPostStatus.COMPLETED,
    title: 'Cafe Storefront Aluminum Facade & Signage Frame',
    desc: 'Fabricate thermal-break glass storefront with hinged entry door and reinforced steel pergola.',
    type: 'Shop',
    space: '95 m²',
    loc: 29,
    budget: 88000,
    trades: [
      { type: trade_types.ALUMETAL, count: 2 },
      { type: trade_types.IRONWORK, count: 1 },
    ],
  },

  // --- 6 IN_PROGRESS POSTS (active contracts with mix of completed, pending verification, unpaid & rejected payments!) ---
  {
    status: JobPostStatus.IN_PROGRESS,
    title: 'Three-Bedroom Apartment Full Finishing in Fifth Settlement',
    desc: 'Complete finishing package from rough plumbing and wiring through gypsum ceilings and final paint.',
    type: 'Apartment',
    space: '220 m²',
    loc: 0,
    budget: 260000,
    trades: [
      { type: trade_types.PLUMBING, count: 2 },
      { type: trade_types.ELECTRICAL, count: 2 },
      { type: trade_types.PAINTING, count: 2 },
    ],
  },
  {
    status: JobPostStatus.IN_PROGRESS,
    title: 'Smart Villa Automation Upgrade in Sheikh Zayed',
    desc: 'Retrofit KNX dimmers, door sensors, climate scheduling, and six exterior IP cameras.',
    type: 'Villa',
    space: '360 m²',
    loc: 9,
    budget: 125000,
    trades: [{ type: trade_types.SMART_HOME, count: 2 }, { type: trade_types.HVAC, count: 1 }],
  },
  {
    status: JobPostStatus.IN_PROGRESS,
    title: 'Luxury Marble Lobby & Staircase in San Stefano',
    desc: 'Install bookmatched marble wall slabs, recessed step lighting, and glass balustrades.',
    type: 'Duplex',
    space: '270 m²',
    loc: 19,
    budget: 145000,
    trades: [
      { type: trade_types.MARBLE_GRANITE, count: 2 },
      { type: trade_types.GLASS_MIRRORS, count: 1 },
    ],
  },
  {
    status: JobPostStatus.IN_PROGRESS,
    title: 'Modern Kitchen Cabinetry & Parquet in Mansoura',
    desc: 'Install PVC-core lacquered kitchen cabinets with soft-close hinges and waterproof SPC flooring.',
    type: 'Apartment',
    space: '170 m²',
    loc: 22,
    budget: 112000,
    trades: [{ type: trade_types.CARPENTRY, count: 2 }, { type: trade_types.FLOORING, count: 1 }],
  },
  {
    status: JobPostStatus.IN_PROGRESS,
    title: 'Roof Garden Pergola & Irrigation in Hurghada',
    desc: 'Build shaded steel pergola with wooden louvers, planters, and automatic evening lighting.',
    type: 'Villa',
    space: '140 m²',
    loc: 29,
    budget: 98000,
    trades: [{ type: trade_types.LANDSCAPING, count: 2 }, { type: trade_types.IRONWORK, count: 2 }],
  },
  {
    status: JobPostStatus.IN_PROGRESS,
    title: 'Boutique Startup Office Fit-Out in Maadi',
    desc: 'Build acoustic glass meeting rooms, gypsum board partitions, track lights, and epoxy touches.',
    type: 'Office',
    space: '155 m²',
    loc: 2,
    budget: 168000,
    trades: [
      { type: trade_types.INTERIOR_DESIGN, count: 1 },
      { type: trade_types.GLASS_MIRRORS, count: 1 },
      { type: trade_types.GYPSUM_BOARD, count: 2 },
    ],
  },

  // --- 2 CANCELLED POSTS (with TERMINATED contracts) ---
  {
    status: JobPostStatus.CANCELLED,
    title: 'Old Apartment Electrical Panel Upgrade in Haram',
    desc: 'Upgrade single-phase meter board to three-phase panel and replace old living room sockets.',
    type: 'Apartment',
    space: '120 m²',
    loc: 14,
    budget: 19000,
    trades: [{ type: trade_types.ELECTRICAL, count: 1 }],
  },
  {
    status: JobPostStatus.CANCELLED,
    title: 'Exterior Balcony Iron Grilles in Ismailia',
    desc: 'Install custom wrought-iron protection grilles on two second-floor balconies.',
    type: 'Apartment',
    space: '135 m²',
    loc: 26,
    budget: 22000,
    trades: [{ type: trade_types.IRONWORK, count: 1 }],
  },

  // --- 6 OPEN POSTS (open for applications & invitations) ---
  {
    status: JobPostStatus.OPEN,
    title: 'Need Tiler & Plumber for Master Bath Remodel in Nasr City',
    desc: 'Strip old tiles, add membrane waterproofing, relocate shower drain, and install 60x60 porcelain.',
    type: 'Apartment',
    space: '140 m²',
    loc: 1,
    budget: 42000,
    trades: [{ type: trade_types.PLUMBING, count: 1 }, { type: trade_types.TILING, count: 1 }],
  },
  {
    status: JobPostStatus.OPEN,
    title: 'Gypsum Ceiling & Recessed Spotlights in Tanta',
    desc: 'Looking for experienced crew to complete flat ceiling drops in living area and hallway.',
    type: 'Apartment',
    space: '160 m²',
    loc: 24,
    budget: 27000,
    trades: [{ type: trade_types.GYPSUM_BOARD, count: 2 }, { type: trade_types.ELECTRICAL, count: 1 }],
  },
  {
    status: JobPostStatus.OPEN,
    title: 'Soundproof Windows for Apartment on Miami Corniche',
    desc: 'Replace three sea-facing windows with rust-resistant UPVC or Jumbo aluminum double glazing.',
    type: 'Apartment',
    space: '125 m²',
    loc: 20,
    budget: 49000,
    trades: [{ type: trade_types.ALUMETAL, count: 1 }],
  },
  {
    status: JobPostStatus.OPEN,
    title: 'Smart Lock, CCTV & Video Intercom Setup in Rehab City',
    desc: 'Install Wi-Fi video doorbell, digital lock on armored door, and four corridor cameras.',
    type: 'Apartment',
    space: '150 m²',
    loc: 7,
    budget: 23000,
    trades: [{ type: trade_types.SMART_HOME, count: 1 }],
  },
  {
    status: JobPostStatus.OPEN,
    title: 'Fresh Repaint & Accent Wall in Zagazig Villa',
    desc: 'Repaint two floors in warm off-white matte finish and treat minor damp spots near windows.',
    type: 'Villa',
    space: '250 m²',
    loc: 28,
    budget: 46000,
    trades: [{ type: trade_types.PAINTING, count: 2 }, { type: trade_types.PLASTERING, count: 1 }],
  },
  {
    status: JobPostStatus.OPEN,
    title: 'Split AC Piping Rough-In for New Capital Apartment',
    desc: 'Pre-install insulated copper ducts and concealed condensate drains before final plastering.',
    type: 'Apartment',
    space: '195 m²',
    loc: 8,
    budget: 38000,
    trades: [{ type: trade_types.HVAC, count: 2 }],
  },

  // --- 2 BANNED POSTS (admin moderation) ---
  {
    status: JobPostStatus.BANNED,
    title: 'Urgent Cash Finishing Deal Outside Platform',
    desc: 'Post flagged by moderators for requesting direct off-platform payments and unverified materials.',
    type: 'Shop',
    space: '80 m²',
    loc: 13,
    budget: 15000,
    trades: [{ type: trade_types.PAINTING, count: 1 }],
  },
  {
    status: JobPostStatus.BANNED,
    title: 'Unlicensed Structural Wall Removal in Heliopolis',
    desc: 'Removed by moderators because load-bearing demolition requires licensed engineering permits.',
    type: 'Apartment',
    space: '170 m²',
    loc: 3,
    budget: 60000,
    trades: [{ type: trade_types.PLASTERING, count: 2 }],
  },
];

const APP_MESSAGES = [
  'We can start immediately with our full team and bring sample material catalogues during site inspection.',
  'Quote covers labor, standard installation consumables, and a 6-month workmanship warranty.',
  'We recently finished two similar units in the same district and can share photos upon request.',
  'Timeline includes daily cleanup and structured milestone inspections before each payment.',
  'All technicians are experienced with laser leveling and modern concealed systems.',
  'Happy to visit the site this week to confirm exact measurements and finalize the bill of quantities.',
];

const REVIEW_COMMENTS = [
  { rating: 5, comment: 'Clean execution and right on schedule. The crew kept the apartment tidy every single day.' },
  { rating: 5, comment: 'Excellent attention to detail and fair pricing. Highly recommended for New Cairo finishing.' },
  { rating: 4, comment: 'Very good workmanship overall. Minor delay on the final touch-up, but results look fantastic.' },
  { rating: 5, comment: 'Professional team, clear milestones, and honest advice on which materials to buy.' },
  { rating: 4, comment: 'Solid quality and smooth communication throughout the project.' },
  { rating: 5, comment: 'Best finishing experience we have had in Egypt. Zero surprises on the final invoice.' },
  { rating: 3, comment: 'Work quality was acceptable and matches the agreed budget, though scheduling needed follow-up.' },
  { rating: 5, comment: 'Laser-straight alignment and spotless finishing. Will definitely hire again for the upstairs floor.' },
  { rating: 4, comment: 'Reliable technicians who solved an unexpected piping issue quickly without overcharging.' },
  { rating: 5, comment: 'Transformed our living area exactly like the 3D render. Worth every pound.' },
];

const CHAT_THREADS = [
  [
    'Salam alaykom, can you visit the apartment on Thursday afternoon to review the measurements?',
    'Wa alaykom alsalam! Yes, Thursday around 3 PM works well. Please share the building entrance details.',
    'Perfect, I will send the pin on the morning of the visit.',
  ],
  [
    'We approved the first milestone. When will the team bring the porcelain spacers and adhesive?',
    'Delivery is scheduled for Saturday at 9 AM. Our tiler will start layout marking right after.',
    'Great, the doorman will let the truck into the garage.',
  ],
  [
    'Could you confirm whether the paint quote includes Jotun Fenomastic primer?',
    'Yes, it covers one coat of primer, three coats of putty, and two finishing coats.',
  ],
  [
    'The payment receipt for milestone 2 has been uploaded and is waiting for admin verification.',
    'Thank you! Once confirmed we will lock in the installation crew for the final phase.',
  ],
];

// ==========================================
// SEED FUNCTION
// ==========================================
export const seedSampleData = async (db = prisma, { uploadFiles = true } = {}) => {
  const moderatorEmails = MODERATORS.map((m) => m.email);
  const existing = await db.user.count({
    where: {
      OR: [
        { email: { in: moderatorEmails } },
        { email: { endsWith: '@shatably-sample.eg' } },
      ],
    },
  });

  if (existing > 0) {
    sampleLogger.warn(
      { existingSampleUsers: existing },
      'Sample data already present; skipping. Run npm run prisma:purge-users first to re-seed cleanly.'
    );
    return { skipped: true, existingSampleUsers: existing };
  }

  const passwordHash = await hashPassword(DEFAULT_SAMPLE_PASSWORD);
  const existingSuperAdmin = await db.admin.findFirst({
    where: { role: AdminRole.SUPER_ADMIN },
    select: { u_id: true },
  });

  // Arrays for bulk createMany calls (strict FK order)
  const users = [];
  const admins = [];
  const clients = [];
  const providers = [];
  const providerTrades = [];
  const providerDocs = [];
  const workers = [];
  const companies = [];
  const jobPosts = [];
  const jobPostTrades = [];
  const jobPostPhotos = [];
  const applications = [];
  const invitations = [];
  const contracts = [];
  const milestones = [];
  const payments = [];
  const reviews = [];
  const portfolioItems = [];
  const portfolioImages = [];
  const contractPortfolios = [];
  const chats = [];
  const messages = [];
  const notifications = [];

  // 1. Moderators (2)
  const reviewerAdminIds = existingSuperAdmin ? [existingSuperAdmin.u_id] : [];
  for (const mod of MODERATORS) {
    const u_id = randomUUID();
    const loc = EGYPT_LOCATIONS[mod.loc];
    users.push({
      u_id,
      fname: mod.fname,
      lname: mod.lname,
      email: mod.email,
      phone_num: randomEgyptianPhone(),
      password: passwordHash,
      city: loc.city,
      area: loc.area,
      street: loc.street,
      status: UserStatus.ACTIVE,
      preferred_lang: 'en',
      created_at: daysAgo(randBetween(190, 240)),
    });
    admins.push({ u_id, role: AdminRole.MODERATOR });
    reviewerAdminIds.push(u_id);
  }
  const pickAdminId = () => pick(reviewerAdminIds);

  // 2. Clients (20)
  const clientIds = [];
  const activeClientIds = [];
  CLIENTS.forEach((c, idx) => {
    const u_id = randomUUID();
    const loc = EGYPT_LOCATIONS[c.loc];
    const slug = `${c.fname}.${c.lname}`.toLowerCase().replace(/[^a-z.]/g, '');
    const status = idx === CLIENTS.length - 1 ? UserStatus.SUSPENDED : UserStatus.ACTIVE;

    users.push({
      u_id,
      fname: c.fname,
      lname: c.lname,
      email: `${slug}.client${idx + 1}@shatably-sample.eg`,
      phone_num: randomEgyptianPhone(),
      password: passwordHash,
      city: loc.city,
      area: loc.area,
      street: loc.street,
      status,
      preferred_lang: c.lang,
      created_at: daysAgo(randBetween(45, 200)),
    });
    clients.push({ u_id });
    clientIds.push(u_id);
    if (status === UserStatus.ACTIVE) activeClientIds.push(u_id);
  });

  // 3. Providers: Workers + Contracting Companies
  const approvedProviderMeta = []; // { u_id, trades }
  const allProviderIds = [];
  const providerDisplayNameById = new Map();

  const registerProvider = (p, idx, isCompany) => {
    const u_id = randomUUID();
    const loc = EGYPT_LOCATIONS[p.loc];
    const slug = `${p.fname}.${p.lname}`.toLowerCase().replace(/[^a-z.]/g, '');
    const tag = isCompany ? 'company' : 'worker';
    const createdAt = daysAgo(randBetween(25, 210));
    const isApproved = p.docStatus === ProviderDocStatus.APPROVED;
    providerDisplayNameById.set(u_id, isCompany ? p.companyName : `${p.fname} ${p.lname}`);

    users.push({
      u_id,
      fname: p.fname,
      lname: p.lname,
      email: `${slug}.${tag}${idx + 1}@shatably-sample.eg`,
      phone_num: randomEgyptianPhone(),
      password: passwordHash,
      city: loc.city,
      area: loc.area,
      street: loc.street,
      status: p.userStatus ?? UserStatus.ACTIVE,
      preferred_lang: idx % 3 === 0 ? 'en' : 'ar',
      created_at: createdAt,
    });

    providers.push({
      u_id,
      description: p.desc,
      doc_status: p.docStatus,
      avg_rating: null, // Computed from published reviews below
      verified_by_admin_id: isApproved ? pickAdminId() : null,
      verified_at: isApproved ? daysAgo(randBetween(10, 120)) : null,
    });

    for (const trade of p.trades) {
      providerTrades.push({ provider_id: u_id, trade });
    }

    const docCount = p.docStatus === ProviderDocStatus.APPROVED ? 2 : 1;
    for (let d = 1; d <= docCount; d += 1) {
      providerDocs.push({
        id: randomUUID(),
        provider_id: u_id,
        file_url: `${STORAGE.FOLDERS.PROVIDER_DOCS}/sample-${tag}-${idx + 1}-doc-${d}.jpg`,
        uploaded_at: createdAt,
      });
    }

    if (isCompany) {
      companies.push({
        provider_id: u_id,
        name: p.companyName,
        rep_title: p.repTitle,
        found_at: new Date(`${p.foundAt}T00:00:00.000Z`),
      });
    } else {
      workers.push({
        provider_id: u_id,
        hourly_rate: p.rate,
        availability: p.avail,
        experience: p.exp,
      });
    }

    allProviderIds.push(u_id);
    if (p.docStatus === ProviderDocStatus.APPROVED) {
      approvedProviderMeta.push({ u_id, trades: p.trades });
    }

    if (p.docStatus !== ProviderDocStatus.PENDING) {
      notifications.push({
        notification_id: randomUUID(),
        recipient_id: u_id,
        type: NotificationType.DOC_STATUS,
        message: `Your verification documents have been ${p.docStatus.toLowerCase()}`,
        link: '/settings',
        status: p.docStatus === ProviderDocStatus.APPROVED ? NotificationStatus.READ : NotificationStatus.UNREAD,
        created_at: daysAgo(randBetween(10, 110)),
      });
    }
  };

  WORKER_PROFILES.forEach((p, i) => registerProvider(p, i, false));
  COMPANY_PROFILES.forEach((p, i) => registerProvider(p, i, true));

  // Helper to pick an approved provider matching a post's trades
  const pickMatchingProviders = (tradesNeeded, count, excludeIds = new Set()) => {
    const tradeSet = new Set(tradesNeeded.map((t) => t.type));
    const exact = approvedProviderMeta.filter(
      (p) => !excludeIds.has(p.u_id) && p.trades.some((t) => tradeSet.has(t))
    );
    const fallback = approvedProviderMeta.filter(
      (p) => !excludeIds.has(p.u_id) && !exact.includes(p)
    );
    return [...pickMany(exact, count), ...pickMany(fallback, Math.max(0, count - exact.length))];
  };

  // Track provider ratings from published reviews
  const ratingsByProvider = new Map();
  const chatPairKeys = new Set();
  const addChatWithMessages = (clientId, providerId, createdAt) => {
    const key = `${clientId}:${providerId}`;
    if (chatPairKeys.has(key)) return;
    chatPairKeys.add(key);

    const chat_id = randomUUID();
    chats.push({
      chat_id,
      client_id: clientId,
      provider_id: providerId,
      created_at: createdAt,
    });

    const thread = pick(CHAT_THREADS);
    thread.forEach((content, i) => {
      const sentAt = new Date(createdAt.getTime() + (i + 1) * 3600 * 1000 * randBetween(2, 18));
      const senderId = i % 2 === 0 ? clientId : providerId;
      const isLast = i === thread.length - 1;
      messages.push({
        chat_id,
        msg_id: randomUUID(),
        sender_id: senderId,
        content,
        sent_at: sentAt,
        read_at: isLast && randomInt(0, 3) === 0 ? null : new Date(sentAt.getTime() + 1800 * 1000),
      });
    });
  };

  // 4. Job Posts (36), Applications (~70+), Invitations (24+), Contracts (28),
  //    Milestones (~70+), Payments (~70+), Reviews (20), Portfolios (20)
  let completedIdx = 0;
  let activeIdx = 0;
  let terminatedIdx = 0;
  const openPosts = [];

  POST_BLUEPRINTS.forEach((bp, idx) => {
    const post_id = randomUUID();
    const loc = EGYPT_LOCATIONS[bp.loc];
    const postedBy =
      bp.status === JobPostStatus.BANNED
        ? clientIds[clientIds.length - 1]
        : activeClientIds[idx % activeClientIds.length];

    let createdAgoDays;
    if (bp.status === JobPostStatus.COMPLETED) createdAgoDays = randBetween(55, 195);
    else if (bp.status === JobPostStatus.IN_PROGRESS) createdAgoDays = randBetween(18, 60);
    else if (bp.status === JobPostStatus.CANCELLED) createdAgoDays = randBetween(40, 120);
    else if (bp.status === JobPostStatus.OPEN) createdAgoDays = randBetween(1, 20);
    else createdAgoDays = randBetween(10, 45);

    const postCreatedAt = daysAgo(createdAgoDays);

    jobPosts.push({
      post_id,
      posted_by: postedBy,
      title: bp.title,
      description: bp.desc,
      property_type: bp.type,
      property_space: bp.space,
      location: `${loc.area}, ${loc.city}`,
      budget: bp.budget,
      status: bp.status,
      created_at: postCreatedAt,
    });

    for (const tr of bp.trades) {
      jobPostTrades.push({ post_id, type: tr.type, count: tr.count });
    }

    const photoCount = bp.status === JobPostStatus.BANNED ? 1 : randBetween(1, 2);
    for (let ph = 1; ph <= photoCount; ph += 1) {
      jobPostPhotos.push({
        id: randomUUID(),
        post_id,
        photo_url: `${STORAGE.FOLDERS.POST_PHOTOS}/sample-post-${idx + 1}-${ph}.jpg`,
      });
    }

    if (bp.status === JobPostStatus.BANNED) {
      notifications.push({
        notification_id: randomUUID(),
        recipient_id: postedBy,
        type: NotificationType.POST_STATUS,
        message: `Your post '${bp.title}' was removed by moderation`,
        link: `/posts/${post_id}`,
        status: NotificationStatus.UNREAD,
        created_at: daysAgo(Math.max(1, createdAgoDays - 2)),
      });
      return;
    }

    if (bp.status === JobPostStatus.OPEN) {
      openPosts.push({ post_id, postedBy, bp, postCreatedAt });
      const applicants = pickMatchingProviders(bp.trades, 3);
      applicants.forEach((prov, aIdx) => {
        const appStatus =
          aIdx === 2 && idx % 2 === 0 ? ApplicationStatus.WITHDRAWN : ApplicationStatus.PENDING;
        applications.push({
          app_id: randomUUID(),
          post_id,
          provider_id: prov.u_id,
          bid: roundTo(randBetween(Math.floor(bp.budget * 0.85), Math.floor(bp.budget * 1.1)), 500),
          message: pick(APP_MESSAGES),
          start_date: dateOnly(daysFromNow(randBetween(3, 21))),
          duration: `${randBetween(2, 8)} weeks`,
          status: appStatus,
        });

        notifications.push({
          notification_id: randomUUID(),
          recipient_id: postedBy,
          type: NotificationType.NEW_APPLICATION,
          message: `New bid received on '${bp.title}'`,
          link: `/posts/${post_id}`,
          status: NotificationStatus.UNREAD,
          created_at: daysAgo(Math.max(0, createdAgoDays - randBetween(1, 5))),
        });
      });
      return;
    }

    // COMPLETED, IN_PROGRESS, CANCELLED -> each has 1 ACCEPTED app + 1-2 competing apps + 1 contract
    const selectedProviders = pickMatchingProviders(bp.trades, 2);
    const winningProvider = selectedProviders[0];
    const competingProvider = selectedProviders[1];

    const app_id = randomUUID();
    const bid = roundTo(randBetween(Math.floor(bp.budget * 0.88), Math.floor(bp.budget * 1.05)), 500);
    const startDate = dateOnly(daysAgo(Math.max(5, createdAgoDays - 4)));

    applications.push({
      app_id,
      post_id,
      provider_id: winningProvider.u_id,
      bid,
      message: pick(APP_MESSAGES),
      start_date: startDate,
      duration: `${randBetween(2, 10)} weeks`,
      status: ApplicationStatus.ACCEPTED,
    });

    if (competingProvider) {
      applications.push({
        app_id: randomUUID(),
        post_id,
        provider_id: competingProvider.u_id,
        bid: roundTo(randBetween(Math.floor(bp.budget * 0.92), Math.floor(bp.budget * 1.18)), 500),
        message: pick(APP_MESSAGES),
        start_date: startDate,
        duration: `${randBetween(3, 12)} weeks`,
        status: ApplicationStatus.REJECTED,
      });
    }

    const contractCreatedAt = daysAgo(Math.max(4, createdAgoDays - 5));
    const c_id = randomUUID();
    const contractStatus =
      bp.status === JobPostStatus.COMPLETED
        ? ContractStatus.COMPLETED
        : bp.status === JobPostStatus.IN_PROGRESS
          ? ContractStatus.ACTIVE
          : ContractStatus.TERMINATED;

    contracts.push({
      c_id,
      app_id,
      status: contractStatus,
      created_at: contractCreatedAt,
    });

    // Split accepted bid cleanly into 2 or 3 milestones summing strictly to `bid`
    const milestoneCount = bp.status === JobPostStatus.IN_PROGRESS ? 3 : idx % 2 === 0 ? 3 : 2;
    const amounts = [];
    let remaining = bid;
    for (let m = 0; m < milestoneCount; m += 1) {
      if (m === milestoneCount - 1) {
        amounts.push(remaining);
      } else {
        const share = roundTo(bid / milestoneCount, 250);
        amounts.push(share);
        remaining -= share;
      }
    }

    const milestoneTitles =
      milestoneCount === 3
        ? ['Site Prep & Rough-In', 'Core Installation', 'Finishing & Handover']
        : ['Mobilization & Primary Work', 'Completion & Final Inspection'];

    for (let m = 0; m < milestoneCount; m += 1) {
      const m_id = randomUUID();
      let mStatus;
      let pStatus = null; // Payment rows exist ONLY for COMPLETED milestones (Phase 4 & 5 rule)
      let paidAt = null;
      let verificationImg = null;
      let approvedBy = null;
      const dueDate =
        bp.status === JobPostStatus.COMPLETED
          ? dateOnly(daysAgo(Math.max(3, createdAgoDays - (m + 1) * 14)))
          : dateOnly(daysFromNow((m - 1) * 14 + 7));
      const pCreatedAt = daysAgo(Math.max(1, createdAgoDays - (m + 1) * 10));

      if (contractStatus === ContractStatus.COMPLETED) {
        mStatus = MilestoneStatus.COMPLETED;
        pStatus = PaymentStatus.COMPLETED;
        paidAt = daysAgo(Math.max(1, createdAgoDays - (m + 1) * 12));
        verificationImg = `${STORAGE.FOLDERS.PAYMENT_PROOFS}/sample-pay-${c_id.slice(0, 8)}-m${m + 1}.jpg`;
        approvedBy = pickAdminId();
      } else if (contractStatus === ContractStatus.ACTIVE) {
        if (m === 0) {
          mStatus = MilestoneStatus.COMPLETED;
          if (activeIdx < 3) {
            pStatus = PaymentStatus.COMPLETED;
            paidAt = daysAgo(Math.max(2, createdAgoDays - 12));
            verificationImg = `${STORAGE.FOLDERS.PAYMENT_PROOFS}/sample-pay-${c_id.slice(0, 8)}-m1.jpg`;
            approvedBy = pickAdminId();
          } else if (activeIdx < 5) {
            pStatus = PaymentStatus.PENDING_VERIFICATION;
            verificationImg = `${STORAGE.FOLDERS.PAYMENT_PROOFS}/sample-pay-${c_id.slice(0, 8)}-m1.jpg`;
          } else {
            pStatus = PaymentStatus.REJECTED;
            verificationImg = `${STORAGE.FOLDERS.PAYMENT_PROOFS}/sample-pay-${c_id.slice(0, 8)}-m1-rej.jpg`;
          }
        } else if (m === 1) {
          if (activeIdx < 3) {
            mStatus = MilestoneStatus.COMPLETED;
            if (activeIdx === 2) {
              pStatus = PaymentStatus.PENDING_VERIFICATION;
              verificationImg = `${STORAGE.FOLDERS.PAYMENT_PROOFS}/sample-pay-${c_id.slice(0, 8)}-m2.jpg`;
            } else {
              pStatus = PaymentStatus.UNPAID;
            }
          } else {
            // Submitted for client confirmation — no payment created until client approves
            mStatus = MilestoneStatus.SUBMITTED;
          }
        } else {
          mStatus = activeIdx % 2 === 0 ? MilestoneStatus.IN_PROGRESS : MilestoneStatus.PENDING;
        }
      } else {
        // TERMINATED
        if (m === 0 && terminatedIdx === 0) {
          mStatus = MilestoneStatus.COMPLETED;
          pStatus = PaymentStatus.COMPLETED;
          paidAt = daysAgo(Math.max(5, createdAgoDays - 15));
          verificationImg = `${STORAGE.FOLDERS.PAYMENT_PROOFS}/sample-pay-${c_id.slice(0, 8)}-m1.jpg`;
          approvedBy = pickAdminId();
        } else {
          mStatus = MilestoneStatus.PENDING;
        }
      }

      milestones.push({
        m_id,
        app_id,
        title: milestoneTitles[m],
        description: `${milestoneTitles[m]} for ${bp.title}.`,
        amount: amounts[m],
        due_date: dueDate,
        status: mStatus,
      });

      if (pStatus) {
        payments.push({
          p_id: randomUUID(),
          milestone_id: m_id,
          fee_percent: PLATFORM_FEE_PERCENT,
          verification_img: verificationImg,
          approved_by_admin_id: approvedBy,
          status: pStatus,
          created_at: pCreatedAt,
          paid_at: paidAt,
        });
      }
    }

    // Add chat between contract participants
    addChatWithMessages(postedBy, winningProvider.u_id, contractCreatedAt);

    // Record an ACCEPTED invitation for the first 8 hired contracts (matches real transition: accepted by applying)
    if (invitations.length < 8) {
      invitations.push({
        inv_id: randomUUID(),
        post_id,
        provider_id: winningProvider.u_id,
        message: `Hello! We liked your portfolio and invited you to apply for '${bp.title}'.`,
        status: InvitationStatus.ACCEPTED,
      });
    }

    if (contractStatus === ContractStatus.COMPLETED) {
      // Review (20 total: 19 PUBLISHED + 1 UNPUBLISHED for moderation)
      const rev = REVIEW_COMMENTS[completedIdx % REVIEW_COMMENTS.length];
      const reviewStatus = completedIdx === 19 ? ReviewStatus.UNPUBLISHED : ReviewStatus.PUBLISHED;
      reviews.push({
        r_id: randomUUID(),
        contract_id: c_id,
        rating: rev.rating,
        comment: rev.comment,
        status: reviewStatus,
        created_at: daysAgo(Math.max(2, createdAgoDays - 42)),
      });

      if (reviewStatus === ReviewStatus.PUBLISHED) {
        const list = ratingsByProvider.get(winningProvider.u_id) || [];
        list.push(rev.rating);
        ratingsByProvider.set(winningProvider.u_id, list);
      }

      // Portfolio showcase linked to the completed contract
      const pid = randomUUID();
      portfolioItems.push({
        pid,
        title: bp.title,
        description: `Completed ${bp.type.toLowerCase()} project in ${loc.area}, ${loc.city} (${bp.space}).`,
      });
      contractPortfolios.push({ contract_id: c_id, pid });
      for (let img = 1; img <= 2; img += 1) {
        portfolioImages.push({
          id: randomUUID(),
          pid,
          image_url: `${STORAGE.FOLDERS.PORTFOLIO}/sample-portfolio-${completedIdx + 1}-${img}.jpg`,
        });
      }

      notifications.push({
        notification_id: randomUUID(),
        recipient_id: winningProvider.u_id,
        type: NotificationType.NEW_REVIEW,
        message: `You received a ${rev.rating}-star review for '${bp.title}'`,
        link: '/providers/me',
        status: NotificationStatus.READ,
        created_at: daysAgo(Math.max(2, createdAgoDays - 42)),
      });

      completedIdx += 1;
    } else if (contractStatus === ContractStatus.ACTIVE) {
      notifications.push({
        notification_id: randomUUID(),
        recipient_id: postedBy,
        type: NotificationType.MILESTONE_STATUS,
        message: `Milestone update on '${bp.title}'`,
        link: `/contracts/${c_id}`,
        status: NotificationStatus.UNREAD,
        created_at: daysAgo(randBetween(1, 7)),
      });
      activeIdx += 1;
    } else {
      terminatedIdx += 1;
    }
  });

  // 5. Job Invitations (24 unique [post_id, provider_id] pairs total)
  const invitePairs = new Set(invitations.map((inv) => `${inv.post_id}:${inv.provider_id}`));
  const invTarget = 24;
  const openInvStatuses = [InvitationStatus.PENDING, InvitationStatus.PENDING, InvitationStatus.DECLINED];
  for (let pIdx = 0; pIdx < openPosts.length && invitations.length < invTarget; pIdx += 1) {
    const post = openPosts[pIdx];
    for (
      let vIdx = 0;
      vIdx < approvedProviderMeta.length && invitations.length < invTarget;
      vIdx += 1
    ) {
      const provId = approvedProviderMeta[(pIdx * 5 + vIdx) % approvedProviderMeta.length].u_id;
      const pairKey = `${post.post_id}:${provId}`;
      const alreadyApplied = applications.some(
        (a) => a.post_id === post.post_id && a.provider_id === provId
      );
      if (invitePairs.has(pairKey) || alreadyApplied) continue;
      invitePairs.add(pairKey);

      invitations.push({
        inv_id: randomUUID(),
        post_id: post.post_id,
        provider_id: provId,
        message: `Hello! We liked your portfolio and would like to invite you to bid on '${post.bp.title}'.`,
        status: openInvStatuses[invitations.length % openInvStatuses.length],
      });

      notifications.push({
        notification_id: randomUUID(),
        recipient_id: provId,
        type: NotificationType.NEW_INVITATION,
        message: `You were invited to apply for '${post.bp.title}'`,
        link: `/posts/${post.post_id}`,
        status: NotificationStatus.UNREAD,
        created_at: daysAgo(randBetween(1, 10)),
      });
    }
  }

  // Apply computed avg_rating onto providers from published reviews
  for (const prov of providers) {
    const scores = ratingsByProvider.get(prov.u_id);
    if (scores && scores.length > 0) {
      const avg = scores.reduce((sum, s) => sum + s, 0) / scores.length;
      prov.avg_rating = Number(avg.toFixed(2));
    }
  }

  // Insert everything atomically in FK-safe order
  await db.$transaction(
    async (tx) => {
      await tx.user.createMany({ data: users });
      await tx.admin.createMany({ data: admins });
      await tx.client.createMany({ data: clients });
      await tx.provider.createMany({ data: providers });
      await tx.providerTrade.createMany({ data: providerTrades });
      await tx.providerVerificationDoc.createMany({ data: providerDocs });
      await tx.worker.createMany({ data: workers });
      await tx.contractingCompany.createMany({ data: companies });
      await tx.jobPost.createMany({ data: jobPosts });
      await tx.jobPostTrade.createMany({ data: jobPostTrades });
      await tx.jobPostPhoto.createMany({ data: jobPostPhotos });
      await tx.jobApplication.createMany({ data: applications });
      await tx.jobInvitation.createMany({ data: invitations });
      await tx.contract.createMany({ data: contracts });
      await tx.milestone.createMany({ data: milestones });
      await tx.payment.createMany({ data: payments });
      await tx.review.createMany({ data: reviews });
      await tx.portfolioItem.createMany({ data: portfolioItems });
      await tx.portfolioItemImage.createMany({ data: portfolioImages });
      await tx.contractPortfolio.createMany({ data: contractPortfolios });
      await tx.chat.createMany({ data: chats });
      await tx.message.createMany({ data: messages });
      await tx.notification.createMany({ data: notifications });
    },
    { maxWait: 30000, timeout: 60000 }
  );

  const userById = new Map(users.map((u) => [u.u_id, u]));
  const postById = new Map(jobPosts.map((p) => [p.post_id, p]));
  const appById = new Map(applications.map((a) => [a.app_id, a]));
  const milestoneById = new Map(milestones.map((m) => [m.m_id, m]));

  const paymentProofPayloads = payments
    .filter((p) => p.verification_img)
    .map((p) => {
      const ms = milestoneById.get(p.milestone_id);
      const app = appById.get(ms.app_id);
      const post = postById.get(app.post_id);
      const clientUser = userById.get(post.posted_by);
      return {
        key: p.verification_img,
        amountText: formatReceiptAmount(ms.amount, p.fee_percent),
        clientName: `${clientUser.fname} ${clientUser.lname}`.toUpperCase(),
        clientHandle: makeInstaPayHandle(clientUser.fname, clientUser.lname),
        providerName: providerDisplayNameById.get(app.provider_id) ?? 'Shatably Provider',
        accountRef: `SHATABLY-DEMO-${p.p_id.slice(0, 6).toUpperCase()}`,
      };
    });

  const storageResult = uploadFiles
    ? await uploadSampleObjects({
        postPhotoKeys: jobPostPhotos.map((p) => p.photo_url),
        portfolioImageKeys: portfolioImages.map((img) => img.image_url),
        providerDocs: providerDocs.map((d) => ({
          key: d.file_url,
          providerName: providerDisplayNameById.get(d.provider_id) ?? 'Certified Egyptian Contractor',
        })),
        paymentProofs: paymentProofPayloads,
      })
    : { uploaded: 0, skipped: true };

  const countBy = (arr, fn) =>
    arr.reduce((acc, item) => {
      const key = fn(item);
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});

  const summary = {
    users: users.length,
    moderators: admins.length,
    clients: clients.length,
    providers: providers.length,
    workers: workers.length,
    companies: companies.length,
    providerDocsStatus: countBy(providers, (p) => p.doc_status),
    providerTrades: providerTrades.length,
    jobPosts: jobPosts.length,
    jobPostsStatus: countBy(jobPosts, (p) => p.status),
    applications: applications.length,
    invitations: invitations.length,
    contracts: contracts.length,
    contractsStatus: countBy(contracts, (c) => c.status),
    milestones: milestones.length,
    payments: payments.length,
    paymentsStatus: countBy(payments, (p) => p.status),
    reviews: reviews.length,
    portfolios: portfolioItems.length,
    chats: chats.length,
    messages: messages.length,
    notifications: notifications.length,
    uploadedFiles: storageResult.uploaded,
  };

  sampleLogger.info(summary, 'Egyptian sample data seeded');
  return summary;
};

// Removes all verification docs, payment proof photos, and portfolio photos from the DB & storage,
// and ensures fresh PENDING provider verification requests exist in the queue.
export const cleanupPhotosAndAddPending = async (db = prisma) => {
  const passwordHash = await hashPassword(DEFAULT_SAMPLE_PASSWORD);

  const result = await db.$transaction(
    async (tx) => {
      const [docs, paymentProofs, portfolioImgs, existingAdmin] = await Promise.all([
        tx.providerVerificationDoc.findMany({ select: { file_url: true } }),
        tx.payment.findMany({
          where: { verification_img: { not: null } },
          select: { verification_img: true },
        }),
        tx.portfolioItemImage.findMany({ select: { image_url: true } }),
        tx.admin.findFirst({ select: { u_id: true } }),
      ]);

      const [{ count: deletedDocs }, { count: clearedPayments }, { count: deletedPortfolioImgs }] =
        await Promise.all([
          tx.providerVerificationDoc.deleteMany({}),
          tx.payment.updateMany({
            where: { verification_img: { not: null } },
            data: { verification_img: null },
          }),
          tx.portfolioItemImage.deleteMany({}),
        ]);

      // Build candidate extra pending verification requests (4 workers + 2 companies)
      const candidates = [
        ...WORKER_PROFILES.map((p, idx) => ({ p, idx, isCompany: false })),
        ...COMPANY_PROFILES.map((p, idx) => ({ p, idx, isCompany: true })),
      ]
        .filter(({ p }) => p.extraPending)
        .map(({ p, idx, isCompany }) => {
          const slug = `${p.fname}.${p.lname}`.toLowerCase().replace(/[^a-z.]/g, '');
          const tag = isCompany ? 'company' : 'worker';
          return { p, isCompany, email: `${slug}.${tag}${idx + 1}@shatably-sample.eg` };
        });

      const existingUsers = await tx.user.findMany({
        where: { email: { in: candidates.map((c) => c.email) } },
        select: { email: true },
      });
      const existingEmailSet = new Set(existingUsers.map((u) => u.email));
      const toCreate = candidates.filter((c) => !existingEmailSet.has(c.email));

      const newUsers = [];
      const newProviders = [];
      const newTrades = [];
      const newWorkers = [];
      const newCompanies = [];
      const newNotifications = [];

      for (const { p, isCompany, email } of toCreate) {
        const u_id = randomUUID();
        const loc = EGYPT_LOCATIONS[p.loc];
        const createdAt = daysAgo(randBetween(1, 10));

        newUsers.push({
          u_id,
          fname: p.fname,
          lname: p.lname,
          email,
          phone_num: randomEgyptianPhone(),
          password: passwordHash,
          city: loc.city,
          area: loc.area,
          street: loc.street,
          status: UserStatus.ACTIVE,
          preferred_lang: 'ar',
          created_at: createdAt,
        });

        newProviders.push({
          u_id,
          description: p.desc,
          doc_status: ProviderDocStatus.PENDING,
          avg_rating: null,
          verified_by_admin_id: null,
          verified_at: null,
        });

        for (const trade of p.trades) {
          newTrades.push({ provider_id: u_id, trade });
        }

        if (isCompany) {
          newCompanies.push({
            provider_id: u_id,
            name: p.companyName,
            rep_title: p.repTitle,
            found_at: new Date(`${p.foundAt}T00:00:00.000Z`),
          });
        } else {
          newWorkers.push({
            provider_id: u_id,
            hourly_rate: p.rate,
            availability: p.avail,
            experience: p.exp,
          });
        }
      }

      if (newUsers.length > 0) {
        await tx.user.createMany({ data: newUsers });
        await tx.provider.createMany({ data: newProviders });
        await tx.providerTrade.createMany({ data: newTrades });
        if (newWorkers.length > 0) await tx.worker.createMany({ data: newWorkers });
        if (newCompanies.length > 0) await tx.contractingCompany.createMany({ data: newCompanies });
      }

      const totalPendingProviders = await tx.provider.count({
        where: { doc_status: ProviderDocStatus.PENDING },
      });

      return {
        deletedDocs,
        clearedPayments,
        deletedPortfolioImgs,
        addedPendingProviders: newProviders.length,
        totalPendingProviders,
        privateKeys: [
          ...docs.map((d) => d.file_url),
          ...paymentProofs.map((p) => p.verification_img).filter(Boolean),
        ],
        publicKeys: portfolioImgs.map((img) => img.image_url),
      };
    },
    { maxWait: 30000, timeout: 60000 }
  );

  await Promise.all([
    deleteFiles(result.privateKeys, STORAGE.VISIBILITY.PRIVATE),
    deleteFiles(result.publicKeys, STORAGE.VISIBILITY.PUBLIC),
  ]);

  const summary = {
    deletedVerificationPhotos: result.deletedDocs,
    clearedPaymentPhotos: result.clearedPayments,
    deletedPortfolioPhotos: result.deletedPortfolioImgs,
    addedPendingVerificationRequests: result.addedPendingProviders,
    totalPendingVerificationRequests: result.totalPendingProviders,
  };

  sampleLogger.info(summary, 'Photos removed and pending verification requests added');
  return summary;
};

// Backfills missing DB photo rows (if previously cleared) and uploads all sample assets to S3
export const syncSampleFiles = async (db = prisma) => {
  await db.$executeRaw`
    UPDATE provider_verification_docs
    SET file_url = regexp_replace(file_url, '\\.pdf$', '.jpg', 'i')
    WHERE file_url LIKE 'provider-docs/sample-%.pdf'
  `;

  // Restore missing photo rows if previously cleared
  const [providersWithoutDocs, paymentsWithoutProof, portfoliosWithoutImgs, postsWithoutPhotos] =
    await Promise.all([
      db.provider.findMany({
        where: { verificationDocs: { none: {} } },
        select: { u_id: true },
      }),
      db.payment.findMany({
        where: {
          verification_img: null,
          status: { in: [PaymentStatus.COMPLETED, PaymentStatus.PENDING_VERIFICATION, PaymentStatus.REJECTED] },
        },
        select: { p_id: true },
      }),
      db.portfolioItem.findMany({
        where: { images: { none: {} } },
        select: { pid: true },
      }),
      db.jobPost.findMany({
        where: { photos: { none: {} }, status: { not: JobPostStatus.BANNED } },
        select: { post_id: true },
      }),
    ]);

  if (
    providersWithoutDocs.length > 0 ||
    paymentsWithoutProof.length > 0 ||
    portfoliosWithoutImgs.length > 0 ||
    postsWithoutPhotos.length > 0
  ) {
    await db.$transaction(
      async (tx) => {
        if (providersWithoutDocs.length > 0) {
          await tx.providerVerificationDoc.createMany({
            data: providersWithoutDocs.map((p) => ({
              id: randomUUID(),
              provider_id: p.u_id,
              file_url: `${STORAGE.FOLDERS.PROVIDER_DOCS}/sample-provider-${p.u_id.slice(0, 8)}.jpg`,
            })),
          });
        }
        if (paymentsWithoutProof.length > 0) {
          await tx.$executeRaw`
            UPDATE payments
            SET verification_img = 'payment-proofs/sample-pay-' || left(p_id::text, 8) || '.jpg'
            WHERE verification_img IS NULL
              AND status IN ('COMPLETED'::"PaymentStatus", 'PENDING_VERIFICATION'::"PaymentStatus", 'REJECTED'::"PaymentStatus")
          `;
        }
        if (portfoliosWithoutImgs.length > 0) {
          await tx.portfolioItemImage.createMany({
            data: portfoliosWithoutImgs.flatMap((p) => [
              {
                id: randomUUID(),
                pid: p.pid,
                image_url: `${STORAGE.FOLDERS.PORTFOLIO}/sample-portfolio-${p.pid.slice(0, 8)}-1.jpg`,
              },
              {
                id: randomUUID(),
                pid: p.pid,
                image_url: `${STORAGE.FOLDERS.PORTFOLIO}/sample-portfolio-${p.pid.slice(0, 8)}-2.jpg`,
              },
            ]),
          });
        }
        if (postsWithoutPhotos.length > 0) {
          await tx.jobPostPhoto.createMany({
            data: postsWithoutPhotos.map((p) => ({
              id: randomUUID(),
              post_id: p.post_id,
              photo_url: `${STORAGE.FOLDERS.POST_PHOTOS}/sample-post-${p.post_id.slice(0, 8)}-1.jpg`,
            })),
          });
        }
      },
      { maxWait: 30000, timeout: 60000 }
    );
  }

  const [postPhotos, portfolioImgs, docs, paymentProofs] = await Promise.all([
    db.jobPostPhoto.findMany({
      where: { photo_url: { startsWith: `${STORAGE.FOLDERS.POST_PHOTOS}/sample-` } },
      select: { photo_url: true },
    }),
    db.portfolioItemImage.findMany({
      where: { image_url: { startsWith: `${STORAGE.FOLDERS.PORTFOLIO}/sample-` } },
      select: { image_url: true },
    }),
    db.providerVerificationDoc.findMany({
      where: { file_url: { startsWith: `${STORAGE.FOLDERS.PROVIDER_DOCS}/sample-` } },
      select: {
        file_url: true,
        provider: {
          select: {
            user: { select: { fname: true, lname: true } },
            contractingCompany: { select: { name: true } },
          },
        },
      },
    }),
    db.payment.findMany({
      where: { verification_img: { startsWith: `${STORAGE.FOLDERS.PAYMENT_PROOFS}/sample-` } },
      select: {
        p_id: true,
        fee_percent: true,
        verification_img: true,
        milestone: {
          select: {
            amount: true,
            application: {
              select: {
                jobPost: {
                  select: {
                    client: { select: { user: { select: { fname: true, lname: true } } } },
                  },
                },
                provider: {
                  select: {
                    user: { select: { fname: true, lname: true } },
                    contractingCompany: { select: { name: true } },
                  },
                },
              },
            },
          },
        },
      },
    }),
  ]);

  const result = await uploadSampleObjects({
    postPhotoKeys: postPhotos.map((p) => p.photo_url),
    portfolioImageKeys: portfolioImgs.map((img) => img.image_url),
    providerDocs: docs.map((d) => ({
      key: d.file_url,
      providerName:
        d.provider.contractingCompany?.name ||
        `${d.provider.user.fname} ${d.provider.user.lname}`,
    })),
    paymentProofs: paymentProofs
      .filter((p) => p.verification_img)
      .map((p) => {
        const app = p.milestone.application;
        const clientUser = app.jobPost.client.user;
        const providerName =
          app.provider.contractingCompany?.name ||
          `${app.provider.user.fname} ${app.provider.user.lname}`;
        return {
          key: p.verification_img,
          amountText: formatReceiptAmount(p.milestone.amount, p.fee_percent),
          clientName: `${clientUser.fname} ${clientUser.lname}`.toUpperCase(),
          clientHandle: makeInstaPayHandle(clientUser.fname, clientUser.lname),
          providerName,
          accountRef: `SHATABLY-DEMO-${p.p_id.slice(0, 6).toUpperCase()}`,
        };
      }),
  });

  const summary = {
    restoredProviderDocs: providersWithoutDocs.length,
    restoredPaymentProofs: paymentsWithoutProof.length,
    restoredPortfolioImages: portfoliosWithoutImgs.length * 2,
    restoredPostPhotos: postsWithoutPhotos.length,
    postPhotos: postPhotos.length,
    portfolioImages: portfolioImgs.length,
    providerDocs: docs.length,
    paymentProofs: paymentProofs.length,
    ...result,
  };

  sampleLogger.info(summary, 'Synced all sample files to object storage');
  return summary;
};

// Sanitizes already-seeded data so every row strictly matches Phases 0-8 domain invariants
export const cleanNonMeaningfulSeededData = async (db = prisma) => {
  const result = await db.$transaction(
    async (tx) => {
      // 1. Remove bogus admin DOC_STATUS notifications (the backend never notifies admins on doc upload)
      const { count: deletedAdminNotifs } = await tx.notification.deleteMany({
        where: {
          type: NotificationType.DOC_STATUS,
          recipient: { admin: { isNot: null } },
        },
      });

      // 2. Fix provider DOC_STATUS notification links to '/settings' (Phase 1 providers.js)
      const { count: fixedDocNotifLinks } = await tx.notification.updateMany({
        where: { type: NotificationType.DOC_STATUS, link: '/providers/me' },
        data: { link: '/settings' },
      });

      // 3. Clear verified_by_admin_id / verified_at on non-APPROVED providers (Phase 1 providers.js)
      const { count: fixedRejectedProviders } = await tx.provider.updateMany({
        where: {
          doc_status: { not: ProviderDocStatus.APPROVED },
          OR: [{ verified_by_admin_id: { not: null } }, { verified_at: { not: null } }],
        },
        data: { verified_by_admin_id: null, verified_at: null },
      });

      // 4. Clear approved_by_admin_id / paid_at on non-COMPLETED payments (Phase 5 & 8 payments.js)
      const { count: fixedNonCompletedPayments } = await tx.payment.updateMany({
        where: {
          status: { not: PaymentStatus.COMPLETED },
          OR: [{ approved_by_admin_id: { not: null } }, { paid_at: { not: null } }],
        },
        data: { approved_by_admin_id: null, paid_at: null },
      });

      // 5. Phase 4 & 5 invariant: Payment rows exist ONLY on COMPLETED milestones.
      //    Promote active-contract milestones that have PENDING_VERIFICATION / REJECTED / IN_PROGRESS+UNPAID payments
      //    to COMPLETED so those sample payment states remain valid; delete invalid payments on PENDING/REJECTED milestones.
      const invalidPayments = await tx.payment.findMany({
        where: { milestone: { status: { not: MilestoneStatus.COMPLETED } } },
        select: {
          p_id: true,
          status: true,
          verification_img: true,
          milestone: {
            select: {
              m_id: true,
              status: true,
              application: { select: { contract: { select: { status: true } } } },
            },
          },
        },
      });

      const milestonesToComplete = [];
      const paymentIdsToDelete = [];
      const privateKeysToDelete = [];

      for (const pay of invalidPayments) {
        const contractStatus = pay.milestone.application.contract?.status;
        const msStatus = pay.milestone.status;
        const keepAsCompletedMilestone =
          contractStatus === ContractStatus.ACTIVE &&
          (pay.status === PaymentStatus.PENDING_VERIFICATION ||
            pay.status === PaymentStatus.REJECTED ||
            (pay.status === PaymentStatus.UNPAID && msStatus === MilestoneStatus.IN_PROGRESS));

        if (keepAsCompletedMilestone) {
          milestonesToComplete.push(pay.milestone.m_id);
        } else {
          paymentIdsToDelete.push(pay.p_id);
          if (pay.verification_img) privateKeysToDelete.push(pay.verification_img);
        }
      }

      if (milestonesToComplete.length > 0) {
        await tx.milestone.updateMany({
          where: { m_id: { in: milestonesToComplete } },
          data: { status: MilestoneStatus.COMPLETED },
        });
      }

      const { count: deletedInvalidPayments } =
        paymentIdsToDelete.length > 0
          ? await tx.payment.deleteMany({ where: { p_id: { in: paymentIdsToDelete } } })
          : { count: 0 };

      return {
        deletedAdminNotifs,
        fixedDocNotifLinks,
        fixedRejectedProviders,
        fixedNonCompletedPayments,
        promotedMilestones: milestonesToComplete.length,
        deletedInvalidPayments,
        privateKeysToDelete,
      };
    },
    { maxWait: 30000, timeout: 60000 }
  );

  if (result.privateKeysToDelete.length > 0) {
    await deleteFiles(result.privateKeysToDelete, STORAGE.VISIBILITY.PRIVATE);
  }

  const summary = {
    deletedAdminNotifs: result.deletedAdminNotifs,
    fixedDocNotifLinks: result.fixedDocNotifLinks,
    fixedRejectedProviders: result.fixedRejectedProviders,
    fixedNonCompletedPayments: result.fixedNonCompletedPayments,
    promotedMilestones: result.promotedMilestones,
    deletedInvalidPayments: result.deletedInvalidPayments,
  };

  sampleLogger.info(summary, 'Cleaned non-meaningful seeded data');
  return summary;
};

// Run only when executed directly (not when imported by tests)
const isDirectRun = process.argv[1]
  ?.replace(/\\/g, '/')
  .endsWith('prisma/seed-sample.js');

if (isDirectRun) {
  const syncOnly = process.argv.includes('--sync-files');
  const cleanupPhotos = process.argv.includes('--cleanup-photos');
  const cleanSeeded = process.argv.includes('--clean-seeded');
  try {
    if (cleanSeeded) {
      await cleanNonMeaningfulSeededData();
    } else if (cleanupPhotos) {
      await cleanupPhotosAndAddPending();
    } else if (syncOnly) {
      await syncSampleFiles();
    } else {
      await seedSampleData();
    }
  } catch (err) {
    sampleLogger.error({ err: { message: err.message } }, 'Sample seeding failed');
    process.exitCode = 1;
  } finally {
    await disconnectDB();
  }
}
