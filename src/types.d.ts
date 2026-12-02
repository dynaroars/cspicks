export type StringMap<T> = Record<string, T>;

export interface Publication {
  area: string;
  year: number;
  count: number;
  adjustedcount: number;
}

export interface AreaStats {
  count: number;
  adjusted: number;
}

export interface SchoolAreaStats extends AreaStats {
  faculty: string[];
  facultyStats: StringMap<AreaStats>;
}

export interface Professor {
  name: string;
  affiliation: string;
  homepage?: string;
  scholarid?: string;
  orcid: string | null;
  aliases: string[];
  unitNotes: string[];
  turingAwardYear: number | null;
  acmFellowYear: number | null;
  pubs: Publication[];
}

export interface FilteredProfessor extends Professor {
  areas: StringMap<AreaStats>;
  totalCount: number;
  totalAdjusted: number;
  totalPapers: number;
  rank?: number;
}

export interface School {
  name: string;
  areas: StringMap<SchoolAreaStats>;
  region: string | null;
  country: string | null;
  countryName?: string;
  homepage?: string | null;
}

export interface FilteredSchool extends School {
  areaAdjustedCounts: StringMap<number>;
  facultyAdjustedCounts: StringMap<number>;
  facultyCounts: StringMap<number>;
  totalCount: number;
  totalAdjusted: number;
  score?: number;
  rank?: number | null;
  areaRanks?: StringMap<number>;
  perCapitaScore?: number;
  perCapitaRank?: number;
}

export interface RawData {
  professors: StringMap<Professor>;
  schools: StringMap<School>;
}

export interface FilteredData {
  professors: StringMap<FilteredProfessor>;
  schools: StringMap<FilteredSchool>;
}

export interface AffiliationSegment {
  school: string;
  start: number;
  end: number;
}

export type AffiliationHistory = StringMap<AffiliationSegment[]>;
// null means the OpenAlex institution is intentionally excluded/unmatched -
// see scripts/build-school-aliases.mjs - and callers fall back to the
// original name rather than treating it as an error.
export type SchoolAliasMap = StringMap<string | null>;

export interface ManualAffiliationRow {
  name?: string;
  school?: string;
  start?: string;
  end?: string;
}

export interface CsrankingsFacultyRow {
  name?: string;
  affiliation?: string;
  homepage?: string;
  scholarid?: string;
  orcid?: string;
}

export interface PublicationRow {
  name?: string;
  year?: string;
  area?: string;
  count?: string;
  adjustedcount?: string;
}

export interface InstitutionRow {
  institution?: string;
  region?: string;
  countryabbrv?: string;
  homepage?: string;
}

export interface CountryRow {
  alpha_2?: string;
  name?: string;
}

export interface HonorRow {
  name?: string;
  year?: string;
}

export interface DblpAliasRow {
  alias?: string;
  name?: string;
}

export interface NameChangeRow {
  old_name?: string;
  new_name?: string;
  orcid?: string;
}

export interface NsfInvestigator {
  name: string;
  role: string;
  facultyName: string | null;
  rosterName: string | null;
  affiliation: string | null;
}

export interface NsfAward {
  id: string;
  title: string;
  awardee: string;
  awardDate: string;
  startDate: string;
  endDate: string;
  obligatedAmount: number;
  estimatedAmount: number;
  directorate: string;
  division: string;
  program: string;
  programManager: string;
  active: boolean;
  investigators: NsfInvestigator[];
  collaborativeTotalAmount?: number;
  collaborativeAwardCount?: number;
}

export interface NsfDataset {
  awards: NsfAward[];
  schemaVersion?: number;
  source?: string;
  sourceUrl?: string;
  scope?: string[];
  coverage?: {
    complete?: boolean;
    failures?: number;
    institutionsChecked?: number;
    institutionsTotal?: number;
    facultyChecked?: number;
    facultyTotal?: number;
  };
  methodology?: unknown;
  syncedAt?: string;
  rosterNamesSyncedAt?: string;
}

export interface AttributedNsfAward extends NsfAward {
  role?: string;
  attributedAmount: number;
}

export interface FundingFaculty {
  name: string;
  affiliation: string | null;
  awards: AttributedNsfAward[];
  attributedAmount: number;
  totalAwardAmount: number;
}

export interface FundingSchool {
  name: string;
  awards: AttributedNsfAward[];
  faculty: string[];
  attributedAmount: number;
}

export interface FundingIndex {
  awards: NsfAward[];
  faculty: FundingFaculty[];
  schools: FundingSchool[];
}

export interface Grant {
  id: string;
  name: string;
  shortName: string;
  sponsor: string;
  sponsorCategory: string;
  targetAudience: string[];
  whoFor: string;
  deadline: string;
  deadlineMonth: number;
  amount: string;
  summary: string;
  eligibility: string[];
  topics: string[];
  url: string;
  featured?: boolean;
  /** Deadline is an explicitly labeled projection, not a sponsor-confirmed date. */
  estimated?: boolean;
  status?: 'historical' | string;
  locations?: string[];
  locationLabel?: string;
  /** YYYY-MM-DD the grants routine last confirmed this entry against its official page; drives the audit queue. */
  lastVerifiedAt?: string;
  /** YYYY-MM-DD the entry first appeared in grants.json; drives "New" badges, the Recently added sort, and the feed. */
  addedAt?: string;
  /** Public social-media post that led us to the program; credited on the card. Never the fact source. */
  sourcePost?: string;
  /**
   * Every dated stage of the current (or latest published) cycle, earliest first: whitepaper, executive summary,
   * letter of intent, pre-proposal, full proposal, reference letters... `deadline` stays the human-readable summary.
   */
  deadlines?: GrantDeadlineStage[];
  /** What the official page says about citizenship; omitted until someone has read it for that. */
  citizenship?: GrantCitizenship;
}

export interface GrantDeadlineStage {
  /** Short label as the sponsor names it, e.g. "White paper", "Full proposal", "Reference letters". */
  stage: string;
  /** YYYY-MM-DD. */
  date: string;
  /** true when the sponsor says this stage is required to continue; false when encouraged/optional; omitted if unstated. */
  required?: boolean;
  /** e.g. "By invitation only". */
  note?: string;
}

/**
 * `us-citizen`: US citizens (or nationals) only; `us-citizen-or-pr`: citizens or permanent residents;
 * `open`: open regardless of citizenship; `other`: some other nationality/residency rule (see eligibility).
 */
export type GrantCitizenship = 'us-citizen' | 'us-citizen-or-pr' | 'open' | 'other';

export type JobTrack = 'tenure-track' | 'teaching' | 'research' | 'postdoc' | 'visiting' | 'leadership' | 'industry' | 'internship';
export type JobLevel = 'assistant' | 'associate' | 'full' | 'open';
/** `not-stated`: the posting was read and says nothing about sponsorship. */
export type VisaSponsorship = 'yes' | 'no' | 'case-by-case' | 'not-stated';

/** One US or international academic job posting in `public/jobs.json`. Dates are ISO `YYYY-MM-DD`. */
export interface Job {
  id: string;
  /** CSRankings institution name, so cards can link back into Search; for a lab posting, the lab's `name`. */
  school: string;
  /** `public/labs.json` id when the employer is an industry, company, or national lab rather than a school. */
  lab?: string;
  department: string;
  title: string;
  track: JobTrack;
  level?: JobLevel | null;
  /** CSRankings area keys (`ai`, `sec`, …) the posting names; empty when it names none. */
  areas: string[];
  /** The posting explicitly says it is open to all / any area. */
  anyArea?: boolean;
  /** Country code or name (e.g. 'US', 'CA', 'UK', 'DE'); defaults to 'US'. */
  country?: string;
  /** USPS state code for US postings; province or region for others. */
  state: string;
  city?: string | null;
  deadline?: string | null;
  /** Reviews applications until filled; `deadline` is then a priority date or null. */
  rolling?: boolean;
  reviewBegins?: string | null;
  /** YYYY-MM-DD, or YYYY-MM / YYYY when the posting gives only a month or year. */
  startDate?: string | null;
  postedDate?: string | null;
  /** Last time a crawl or submission confirmed the posting was live. */
  lastSeenAt: string;
  /** Set when the posting is known closed or filled. */
  closedAt?: string | null;
  /** What the posting says about visa sponsorship; omitted until someone has read the posting for it. */
  visaSponsorship?: VisaSponsorship;
  url: string;
  summary?: string | null;
  source: 'crawl' | 'submission';
  /** Public social-media post (Bluesky, Mastodon, X, LinkedIn) that led us to the posting; credited on the card. Never the fact source. */
  sourcePost?: string;
  verified?: boolean;
  /** YYYY-MM-DD the posting first appeared in jobs.json; drives "New" badges, the Recently added sort, and the feed. */
  addedAt?: string;
}

// CS Confs schedule records (csconfs/data/conferences.json)
export interface ConferenceRecord {
  name: string;
  year: number;
  venueKeys: string[];
  /** Curated venue outside the CSRankings/CORE sets: `venueKeys` is empty and `area` names its research area. */
  other?: boolean;
  area?: string | null;
  description?: string | null;
  link?: string | null;
  seriesLink?: string | null;
  date?: string | null;
  place?: string | null;
  abstractDeadline?: string | null;
  deadline?: string | null;
  /** Cutoff time of `deadline` (and of `abstractDeadline` unless it has its own): "AoE", "17:59-05:00", or "23:59Z". Missing = assumed AoE. */
  deadlineTime?: string | null;
  abstractDeadlineTime?: string | null;
  rebuttalDate?: string | null;
  notificationDate?: string | null;
  note?: string | null;
  generalChair?: string | null;
  programChair?: string | null;
  acceptanceRate?: number | null;
  submissions?: number | null;
  estimated?: boolean;
  verified?: boolean;
}

export type ConferenceGroup = [ConferenceRecord, ...ConferenceRecord[]];
