import type { PoolClient } from 'pg';

const curated = `choleIcecream mautkabhai konbhai rajmaShake unemployedTau emotionalAloo padosiKaWifi myselfNobody oreoParatha mainKaunHu
machharKiShaadi galtiSeOnline corporateMajdoor bhainsKaPodcast premiumNalla jalebiPasta badeAaye merakyajata zindagiPending illegalChappal
autoWalaWifi bhindiOnLeave kalSePakka chaiKiKasam idliInDenial gharPeBolunga invisibleTiffin mausiKaRouter dahiInDisguise ekMinuteBhai
thodaAdjustKar fryumsKiDuniya chapatiLag spiltChutney bapuKaBluetooth paniPuriNASA gullyKaMoon bhaiSignalGaya uthJaBeta biskutMissing
kalKaScreenshot khaliTiffin missingDabba bilkulNahi haanMatlab basKarBhai kuchBhiMatlab arreSun tohPhirKya kisnePucha
chargerKahanHai dabbeMeinDabba punjabiPesto meraDataGaya sudharGayaMain chaiPeReturn sabMayaHai ekAurSamosa mondayKhichdi bhaagAloo
petrolKiChutney terraceKaDJ mastMausam zeroDegreeChai paisePending noBatteryBua basEkPage seenPeChhod diyaKya haanJiOkay
smolSamosa almostSamosa blanketUnion bartanBaki nimbuKiMeeting paaniLate bhunaBluetooth badamKaBanda attendanceGhost kaunSaForm
dabbeWalaDon codeWaliChachi missCallMat startKiyaTha baadMeinDekho evictedIdli jeeraKaJet snoozeSamiti manpasandMausi bhootOnMute
aajNahiBoss thakGayaWifi ghantiBajao lunchPending callUthaBhai paneerPassport bharPetBakwaas kyaBolRahe bhaiMatJaa soyaNahiAbhi`.trim().split(/\s+/);

const styles: readonly (readonly [string, string])[] = [
  ['chole rajma jalebi bhindi idli dosa poha upma samosa pakora kachori rabri rasgulla bhujia jeera dahi gajar murukku dhokla fafda lauki besan sabudana papad',
    'Brownie Smoothie Waffle Sundae Cheesecake Muffin Carbonara Burrito Lasagna Slushie Colada Frappe Sorbet Doughnut Tiramisu Gelato Fondue Mochi Cappuccino Cereal'],
  ['alagSe binaBaat kehteHain abhiAbhi sachMein lectureWala thodaSa pureDilSe hamareWale padosWala extraWala kirayeKa udhaarKa asliWala nakliWala eklauta aakhriWala plasticKa galiKa bistarKa shaadiKa hostelKa officeKa gharKa',
    'Samosa Chammach Tiffin Remote Helmet Jumper Charger Cooler Kettle Passport Calendar Toaster Gubbara Chappal Kambal Dabba TikTok Jugaad Drama Kalesh'],
  ['bhains machhar chidiya chipkali khargosh bandar tota kachhua bakri billi lomdi ullu cheenti kauwa mor kabootar gilahri teetar chuha bagula genda oont bater titli',
    'KiReceipt KaResume KiMeeting OnSilent OnLeave KaLawyer KiChitthi KaPodcast KiChutti KaStartup OnPayroll KaIntern KiEntry KaInterview KaEmoji KiHichki KaBudget KaBackup KiBaraat KiReel'],
  ['senti lazy overqualified underpaid anxious confused dramatic hopeful shy sleepy broke dramaticSa stubborn sleepySa shameless skeptical corporate nervous mysterious peculiar secretly stubbornSa hopefulSa',
    'Tawa Handpump Lassi Chhatri Nimbu Jootaa Dudhiya PressureCooker Kulhad Silbatta GolGappa Rumal Takia Batata Biskut Kadhai Khatiya Jalebi Lunchbox Belan'],
  ['humko apunKo mummyKo papaKo chachuKo buaKo mausiKo didiKo tauKo naniKo dadaKo padosiKo bhaiKo madamKo sirKo bhagwanKo munnaKo babluKo gudduKo bhabhiKo jijuKo sarkarKo dostonKo sabko',
    'KyaPata ChaiChahiye WiFiDo PataHai MatBata KalBulana NeendAayi GameKhila PhoneDo MsgKaro YaadHai BhoolGaye JaldiBula SabPata ThodaSamjha HasaMat WaitKara ReplyDe GharBhejo BachaLo'],
];

const names = new Map<string, string>();
for (const name of [...curated, ...styles.flatMap(([starts, ends]) =>
  starts.split(' ').flatMap((start) => ends.split(' ').map((end) => start + end)))]) {
  if (/^[a-z][a-z0-9]{2,27}$/i.test(name) && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
}

export async function seedUsernames(client: PoolClient) {
  if (names.size < 2000) throw new Error('Seed at least 2,000 unique anonymous usernames.');
  await client.query(`insert into username_pool(key,handle,reserved_for,claimed)
    select lower(seed.handle),seed.handle,a.id,a.id is not null from unnest($1::text[]) as seed(handle)
    left join accounts a on lower(a.handle)=lower(seed.handle) on conflict(key) do nothing`, [[...names.values()]]);
  const { rows: [counts] } = await client.query<{ total: number; available: number }>(`
    select count(*)::int as total,count(*) filter(where not claimed)::int as available from username_pool`);
  return counts!;
}
