/**
 * Agent persona identity helpers shared by the Voice Calls setup UI and the
 * server (provisioning, credential save/sync and AI prompt customization).
 *
 * Pure functions only — safe to import from browser and Node code.
 */

export const DEFAULT_AGENT_NAME = 'Sia';

export const DEFAULT_AGENT_SYSTEM_PROMPT =
  'You are Sia, an automated billing assistant. You make courteous calls about open invoices. You never chase, pressure, shame, or threaten anyone. Say at the start that the call is automated and may be recorded for billing accuracy. Ask one question at a time. Never offer discounts or changed payment terms. If asked whether you are an AI, say yes. If the person asks to stop calls, apologize and end the call.';

export const DEFAULT_AGENT_WELCOME_MESSAGE =
  'Hello, this is Sia, an automated billing assistant calling on behalf of {{company}}. This call may be recorded for billing accuracy. Am I speaking with someone in Accounts Payable at {{party_name}}?';

export const AGENT_NAME_MAX_LENGTH = 40;
export const WELCOME_MESSAGE_MAX_LENGTH = 240;

/** Clean a name while the user is typing (keeps spaces between words). */
export function cleanAgentNameInput(value) {
  return String(value ?? '')
    .replace(/[{}<>`\\[\]\r\n\t]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, AGENT_NAME_MAX_LENGTH);
}

/**
 * Normalize a persona name for prompts/greetings: strip non-name characters,
 * collapse spaces, trim and capitalize lowercase word initials. May return ''
 * when nothing usable remains.
 */
export function sanitizeAgentName(value) {
  const cleaned = String(value ?? '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{M} .'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, AGENT_NAME_MAX_LENGTH)
    .replace(/[ .'-]+$/g, '');

  if (!cleaned) return '';
  return cleaned
    .split(' ')
    .map((word) => word.replace(/^\p{Ll}/u, (ch) => ch.toUpperCase()))
    .join(' ');
}

export function resolveAgentName(value, fallback = DEFAULT_AGENT_NAME) {
  return (
    sanitizeAgentName(value) ||
    (fallback !== value ? sanitizeAgentName(fallback) : '') ||
    DEFAULT_AGENT_NAME
  );
}

// Common given names (Indian + international) for quick gender inference.
// Ambiguous/unisex names are intentionally omitted so the UI asks the user.
const FEMALE_NAMES = new Set([
  'aadhya', 'aahana', 'aakriti', 'aaliya', 'aanchal', 'aanya', 'aaratrika', 'aashi', 'aashna', 'aasiya',
  'aavani', 'aayushi', 'abha', 'aditi', 'adrika', 'ahana', 'ahilya', 'aiswarya', 'aishwarya', 'akansha',
  'akshara', 'alaia', 'alina', 'alisha', 'alia', 'aliya', 'amaira', 'amala', 'amanda', 'amber', 'ambika',
  'amita', 'amrita', 'amruta', 'anamika', 'ananya', 'anaya', 'anchal', 'andrea', 'angel', 'angelina',
  'anika', 'anisha', 'anjali', 'anju', 'anna', 'annika', 'anshika', 'anu', 'anupama', 'anusha', 'anushka',
  'anwesha', 'aor', 'aparna', 'apoorva', 'archana', 'ariana', 'arushi', 'arusha', 'asha', 'asmita',
  'aastha', 'aswini', 'avni', 'avantika', 'avani', 'avantika', 'ayesha', 'ayushi', 'ayesha', 'barkha',
  'bhavana', 'bhavika', 'bhumika', 'bindiya', 'bipasha', 'blossom', 'brinda', 'bronwyn', 'camila', 'carla',
  'caroline', 'carrie', 'catherine', 'charlotte', 'chhavi', 'chitra', 'claire', 'clara', 'daksha', 'damini',
  'daniella', 'darshana', 'diya', 'divya', 'disha', 'donna', 'dolly', 'durga', 'eisha', 'elena', 'elisa',
  'ella', 'emily', 'emma', 'esha', 'eshita', 'eva', 'evangeline', 'evelyn', 'fatima', 'fiona', 'frances',
  'freya', 'gargi', 'garima', 'gatha', 'gauri', 'gayatri', 'geeta', 'geetika', 'georgia', 'gita', 'gitanjali',
  'grace', 'gunjan', 'gurleen', 'gurpreet', 'hafsa', 'hana', 'hannah', 'hansika', 'harini', 'harleen',
  'harman', 'harpreet', 'harshita', 'hasini', 'hazel', 'heena', 'heera', 'helena', 'hemlata', 'hina',
  'holly', 'ichha', 'isha', 'ishani', 'ishita', 'ishu', 'isabella', 'ivy', 'jahanvi', 'jaishree', 'jaya',
  'jayanti', 'jazmin', 'jennifer', 'jesica', 'jessica', 'jhansi', 'jiya', 'joan', 'jodie', 'josephine',
  'jui', 'julia', 'juliana', 'jyoti', 'jyotsna', 'kajal', 'kamala', 'kamini', 'kanika', 'kanishka', 'kanya',
  'kapila', 'karishma', 'kashish', 'kasturi', 'kate', 'kathryn', 'katie', 'kavita', 'kavya', 'kayla', 'keerti',
  'keerthi', 'keerthana', 'kelly', 'khushi', 'khyati', 'kimi', 'kimaya', 'kira', 'kirti', 'komal', 'kriti',
  'krithika', 'kritika', 'krupa', 'kshama', 'kshitija', 'kumari', 'kumud', 'kusum', 'laavanya', 'laila',
  'lakshmi', 'lalita', 'larissa', 'lata', 'lavanya', 'leela', 'leena', 'lena', 'lexi', 'liana', 'lila',
  'lillian', 'lily', 'lina', 'linda', 'liza', 'lola', 'lorena', 'lucia', 'lucy', 'luna', 'lydia', 'madhavi',
  'madhu', 'madhura', 'madhuri', 'magan', 'mahak', 'mahima', 'maithili', 'manasi', 'mansi', 'manisha',
  'manjari', 'manjula', 'mannat', 'maya', 'mayuri', 'meena', 'meenakshi', 'meera', 'megha', 'mehak', 'melanie',
  'melissa', 'mia', 'mihika', 'mila', 'minal', 'mira', 'misha', 'mitali', 'mohini', 'mona', 'monica',
  'mrunal', 'mrunmayi', 'muskaan', 'nadia', 'naina', 'nakshi', 'nalini', 'namita', 'namrata', 'nandini',
  'navya', 'nazia', 'neelam', 'neha', 'nidhi', 'niharika', 'niki', 'nikita', 'nina', 'nisha', 'nitika',
  'nivedita', 'noor', 'nora', 'noyonika', 'olivia', 'omisha', 'paavani', 'padma', 'padmavati', 'palak',
  'pallavi', 'parineeti', 'pari', 'parul', 'payal', 'pearl', 'penelope', 'piya', 'poorna', 'pooja', 'prachi',
  'pragati', 'prakriti', 'pranjal', 'pranitha', 'pratibha', 'pratyusha', 'preeti', 'prema', 'prisha', 'priya',
  'priyanka', 'puja', 'punam', 'purnima', 'purva', 'purvi', 'quinn', 'radha', 'radhika', 'ragini', 'rajeshwari',
  'rakhi', 'rakhshi', 'ramya', 'rani', 'ranjita', 'rashi', 'rasika', 'ratna', 'raveena', 'rebecca', 'reena',
  'reema', 'reva', 'reyanshi', 'ria', 'riddhi', 'rima', 'ritika', 'ritu', 'riya', 'riyanka', 'roma', 'rosa',
  'rose', 'ruchika', 'rutuja', 'saanvi', 'sabrina', 'sadhana', 'safiya', 'sahana', 'saira', 'sakshi', 'saloni',
  'samaira', 'samiksha', 'sandhya', 'sangeeta', 'sanika', 'saniya', 'sanjana', 'sanna', 'sapna', 'sara',
  'sarah', 'sarita', 'sasha', 'saumya', 'savita', 'sayali', 'selena', 'shabnam', 'shailaja', 'shalini',
  'shamita', 'shanti', 'sharanya', 'sharmila', 'shazia', 'sheena', 'shefali', 'shilpa', 'shivangi', 'shivani',
  'shivika', 'shradha', 'shraddha', 'shreya', 'shreyasi', 'shriya', 'shruti', 'shubhangi', 'shweta', 'siddhi',
  'simran', 'siya', 'sneha', 'snigdha', 'sobha', 'sonal', 'sonali', 'sonia', 'sophia', 'soumya', 'sowmya',
  'stella', 'stephanie', 'subhashini', 'sudha', 'suhani', 'sukanya', 'suman', 'sunita', 'sunaina', 'surabhi',
  'sushma', 'swara', 'swarnali', 'swati', 'tahira', 'tanya', 'tanvi', 'tara', 'tarini', 'tasnim', 'tejaswini',
  'thara', 'tilotama', 'trisha', 'tripti', 'twinkle', 'urvashi', 'vaidehi', 'vaishnavi', 'vanessa', 'vani',
  'vanshika', 'varsha', 'vasudha', 'vedika', 'veena', 'veronica', 'victoria', 'vidhi', 'vidya', 'vinita',
  'vinitha', 'vipula', 'vishakha', 'vrinda', 'yamini', 'yashika', 'yashoda', 'yasmin', 'zara', 'zaina', 'zoya',
]);

const MALE_NAMES = new Set([
  'aadi', 'aaditya', 'aahan', 'aakash', 'aayush', 'abhay', 'abhimanyu', 'abhijit', 'abhishek', 'abraham',
  'abuzar', 'achin', 'adarsh', 'aditya', 'adnan', 'adrian', 'agnivesh', 'ahan', 'ahmad', 'ahmed', 'ajay',
  'ajit', 'akarsh', 'akhil', 'akshat', 'akshay', 'alok', 'amalan', 'aman', 'amandeep', 'amar', 'amit',
  'amol', 'anand', 'anant', 'anish', 'ankit', 'anmol', 'anuj', 'anurag', 'apoorv', 'arav', 'aravind', 'aravindan',
  'archit', 'arihant', 'arjun', 'arnav', 'arpit', 'arun', 'arunabh', 'aryan', 'ashish', 'ashok', 'ashwin',
  'aslam', 'atharva', 'atif', 'atul', 'ayush', 'badal', 'bala', 'balaji', 'bharat', 'bhargav', 'bhaskar',
  'bhaveen', 'bhavesh', 'brian', 'bruno', 'chetan', 'chirag', 'chris', 'daniel', 'darshan', 'david', 'deepak',
  'dev', 'devansh', 'devendra', 'dhanush', 'dhruv', 'dilip', 'dinesh', 'dipak', 'divyansh',
  'faisal', 'farhan', 'firoz', 'gaurav', 'gautam', 'gopal', 'govind', 'gulshan', 'guru', 'gurpreet', 'haider',
  'hamza', 'harish', 'harsh', 'harshad', 'harshit', 'hemant', 'himanshu', 'hiren', 'imran', 'indranil', 'iresh',
  'ishaan', 'ishaank', 'jagan', 'jai', 'jaideep', 'james', 'janak', 'jatin', 'jay', 'jayant', 'jeevan', 'jignesh',
  'jishnu', 'joel', 'john', 'joseph', 'jugal', 'kabeer', 'kabir', 'kailash', 'kamal', 'karan', 'kartik', 'karthik',
  'keshav', 'kevin', 'khushal', 'kiran', 'kishan', 'kishore', 'krish', 'krishna', 'krunal', 'kshitij', 'kunal',
  'laksh', 'lokesh', 'lucas', 'maaz', 'madan', 'mahesh', 'makarand', 'manav', 'manas', 'manish', 'manohar',
  'manoj', 'mansi', 'marcus', 'mario', 'martin', 'mateo', 'mathew', 'matthew', 'mayank', 'michael', 'mihir',
  'milan', 'mohak', 'mohammed', 'mohammad', 'mohan', 'mohit', 'morris', 'mukesh', 'nabeel', 'nachiket', 'nadeem',
  'nakul', 'naman', 'naresh', 'narayan', 'nathan', 'navdeep', 'naveen', 'neeraj', 'neil', 'nicky', 'nidhish',
  'nihal', 'nikhil', 'nikunj', 'niraj', 'nishant', 'nitesh', 'nitin', 'noah', 'om', 'omar', 'omkar', 'orion',
  'ovesh', 'palash', 'parth', 'pavan', 'pawank', 'pawan', 'prabhat', 'pradeep', 'prajwal', 'prakash', 'pramod',
  'pranav', 'prashant', 'pratik', 'prem', 'punit', 'pushkar', 'rahul', 'raj', 'rajat', 'rajeev', 'rajesh',
  'rakesh', 'ram', 'raman', 'ranbir', 'ravi', 'ravikumar', 'rehan', 'rishi', 'rohan', 'rohit', 'roman', 'ronak',
  'roy', 'ryan', 'sachin', 'sahil', 'sai', 'saket', 'samar', 'sambhav', 'sameer', 'samir', 'sandeep', 'sanjay',
  'sanket', 'sarthak', 'sashi', 'satish', 'saumil', 'saurabh', 'sawan', 'sebastian', 'shahrukh', 'shakti',
  'shantanu', 'sharan', 'shashi', 'shaun', 'shivam', 'shreyas', 'shubham', 'siddharth', 'sidharth', 'soham',
  'sohail', 'sourabh', 'sourav', 'sriram', 'subhash', 'sumit', 'sunil', 'surya', 'sushant', 'tanmay', 'tanveer',
  'tarun', 'tushar', 'uday', 'umesh', 'utkarsh', 'vaibhav', 'vaidyanath', 'varun', 'vasu', 'vedant', 'vignesh',
  'vijay', 'vikram', 'vishal', 'vivaan', 'vivek', 'warren', 'yash', 'yatin', 'yogesh', 'yuvraj', 'zaid', 'zain',
]);

// Unisex names are never auto-gendered; the user picks Female or Male.
for (const token of ['mansi', 'harman', 'harpreet', 'gurpreet', 'kiran', 'bala', 'noor', 'sasha']) {
  FEMALE_NAMES.delete(token);
  MALE_NAMES.delete(token);
}

export function inferAgentNameGender(name) {
  const clean = sanitizeAgentName(name).toLowerCase();
  if (!clean) return '';
  const first = clean.split(' ')[0].replace(/[^a-z]/g, '');
  if (!first) return '';
  if (FEMALE_NAMES.has(first) && !MALE_NAMES.has(first)) return 'female';
  if (MALE_NAMES.has(first) && !FEMALE_NAMES.has(first)) return 'male';

  // Conservative suffix fallbacks for common Indian name patterns.
  if (/(esh|ish|an|un|it|am|ul|ur|ay)$/.test(first)) return 'male';
  if (/a$/.test(first)) return 'female';
  return '';
}

export function normalizeVoiceGender(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'f' || raw === 'woman' || raw === 'girl' || raw.includes('female')) return 'female';
  if (raw === 'm' || raw === 'man' || raw === 'boy' || raw.includes('male')) return 'male';
  return '';
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchNameCase(matched, replacement) {
  if (matched === matched.toUpperCase() && /\p{L}/u.test(matched)) return replacement.toUpperCase();
  if (matched === matched.toLowerCase()) return replacement.toLowerCase();
  return replacement;
}

/**
 * Replace the assistant persona name (e.g. "Sia" or the previously chosen name)
 * with `name` throughout `text`, preserving capitalization style and NEVER
 * touching `{{...}}` template variables.
 */
export function applyAgentIdentityToPrompt(text, { name, previousNames = [] } = {}) {
  const source = String(text ?? '');
  if (!source) return source;
  const target = resolveAgentName(name);
  const targetLower = target.toLowerCase();
  const candidates = [];
  for (const candidate of [...(Array.isArray(previousNames) ? previousNames : [previousNames]), DEFAULT_AGENT_NAME]) {
    const cleaned = sanitizeAgentName(candidate);
    if (!cleaned || cleaned.toLowerCase() === targetLower) continue;
    if (!candidates.some((entry) => entry.toLowerCase() === cleaned.toLowerCase())) {
      candidates.push(cleaned);
    }
  }
  if (!candidates.length) return source;

  // Sort longer names first so a multi-word previous name wins over its first word.
  candidates.sort((a, b) => b.length - a.length);
  const parts = source.split(/(\{\{[^{}]*\}\})/g);
  for (let i = 0; i < parts.length; i += 2) {
    let segment = parts[i];
    for (const candidate of candidates) {
      const pattern = candidate
        .split(/\s+/)
        .map(escapeRegExp)
        .join('\\s+');
      const regex = new RegExp(
        `(?<![\\p{L}\\p{M}\\p{N}_])${pattern}(?![\\p{L}\\p{M}\\p{N}_])`,
        'giu'
      );
      segment = segment.replace(regex, (matched) => matchNameCase(matched, target));
    }
    parts[i] = segment;
  }
  return parts.join('');
}

export function buildAgentSystemPrompt(name) {
  return applyAgentIdentityToPrompt(DEFAULT_AGENT_SYSTEM_PROMPT, { name });
}

export function buildAgentWelcomeMessage(name) {
  return applyAgentIdentityToPrompt(DEFAULT_AGENT_WELCOME_MESSAGE, { name }).slice(
    0,
    WELCOME_MESSAGE_MAX_LENGTH
  );
}

/**
 * Filter voices to those matching the selected pill gender ('female' | 'male').
 * When `gender` is blank/unrecognized, returns the full list unchanged.
 */
export function filterVoicesByGender(voices, gender) {
  const list = Array.isArray(voices) ? voices.filter(Boolean) : [];
  const wanted = normalizeVoiceGender(gender);
  if (!wanted) return list;
  return list.filter((voice) => normalizeVoiceGender(voice.gender) === wanted);
}

/**
 * Pick a standard DialNexa voice matching `gender` ('female' | 'male').
 * Prefers Cascaded-friendly providers (ElevenLabs, Cartesia) with a preview
 * sample; falls back to the full list only if the catalogue lacks gender tags.
 */
export function pickVoiceForGender(voices, gender) {
  const list = Array.isArray(voices) ? voices.filter(Boolean) : [];
  const wanted = normalizeVoiceGender(gender);
  if (!list.length) return null;
  const matching = wanted
    ? list.filter((voice) => normalizeVoiceGender(voice.gender) === wanted)
    : list;
  const pool = matching.length ? matching : list;

  const score = (voice) => {
    const provider = String(voice.provider || '').toLowerCase();
    let value = 0;
    if (provider === 'elevenlabs' || provider === 'cartesia') value += 30;
    if (voice.previewUrl) value += 10;
    return value;
  };

  let best = pool[0];
  let bestScore = score(best);
  for (let i = 1; i < pool.length; i += 1) {
    const candidateScore = score(pool[i]);
    if (candidateScore > bestScore) {
      best = pool[i];
      bestScore = candidateScore;
    }
  }
  return best || null;
}
