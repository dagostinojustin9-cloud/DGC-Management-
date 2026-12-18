/** Field operations constants shared by the API and the web app (Phase 6). */

export const EQUIPMENT_CATEGORIES = {
  heavy: 'Heavy equipment',
  vehicle: 'Vehicle',
  trailer: 'Trailer',
  lift: 'Lift / aerial',
  generator: 'Generator / compressor',
  tool: 'Tool',
  other: 'Other',
} as const;
export type EquipmentCategory = keyof typeof EQUIPMENT_CATEGORIES;

export const EQUIPMENT_STATUSES = {
  available: 'Available',
  in_use: 'In use',
  maintenance: 'In maintenance',
  out_of_service: 'Out of service',
  retired: 'Retired',
} as const;
export type EquipmentStatus = keyof typeof EQUIPMENT_STATUSES;

/** Daily pre-use checklist shown when an operator inspects equipment. */
export const PRE_USE_CHECKLIST: Record<'default' | 'vehicle', string[]> = {
  default: [
    'Fluid levels (engine oil, hydraulic, coolant, fuel)',
    'No leaks under the machine',
    'Tracks / tires and undercarriage',
    'Lights, horn and backup alarm',
    'Seat belt and ROPS / FOPS',
    'Mirrors, glass and camera',
    'Buckets, attachments and pins secured',
    'Fire extinguisher present',
  ],
  vehicle: [
    'Tires and lug nuts',
    'Lights, signals and horn',
    'Brakes and parking brake',
    'Mirrors and windshield',
    'Fluid levels and no leaks',
    'Load secured / hitch and chains (if towing)',
    'Registration and insurance card in vehicle',
  ],
};

export const TIME_OFF_TYPES = {
  vacation: 'Vacation',
  sick: 'Sick',
  personal: 'Personal',
  unpaid: 'Unpaid leave',
  other: 'Other',
} as const;
export type TimeOffType = keyof typeof TIME_OFF_TYPES;

export const INCIDENT_KINDS = {
  incident: 'Incident / injury',
  near_miss: 'Near miss',
  hazard: 'Hazard observation',
} as const;
export type IncidentKind = keyof typeof INCIDENT_KINDS;

export const SEVERITIES = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' } as const;
export type Severity = keyof typeof SEVERITIES;

export interface InspectionTemplate {
  key: string;
  title: string;
  items: string[];
}

/** Built-in inspection checklists (general guidance; not a substitute for the company safety program). */
export const INSPECTION_TEMPLATES: InspectionTemplate[] = [
  {
    key: 'site_walk',
    title: 'Daily site safety walk',
    items: [
      'Site access, gates and signage in place',
      'Housekeeping: walkways clear, debris removed',
      'PPE worn (hard hat, vest, eye protection, boots)',
      'Fall protection at open edges and floor openings',
      'Ladders in good condition and secured',
      'Extension cords and GFCI protection',
      'Fire extinguishers accessible and charged',
      'First aid kit stocked',
      'Excavations protected and barricaded',
      'Material storage stable and secured',
    ],
  },
  {
    key: 'scaffold',
    title: 'Scaffold inspection',
    items: [
      'Competent person inspection tag current',
      'Base plates and mud sills on firm footing',
      'Planking fully decked and secured',
      'Guardrails, midrails and toeboards installed',
      'Safe access (ladder or stair tower)',
      'Ties to structure at required intervals',
      'No damaged frames, braces or pins',
    ],
  },
  {
    key: 'excavation',
    title: 'Excavation and trenching',
    items: [
      'Competent person on site',
      'Utilities located and marked',
      'Protective system (slope, bench, shore or shield) adequate',
      'Spoil kept at least 2 ft from edge',
      'Means of egress within 25 ft of workers',
      'No water accumulation',
      'Atmosphere tested where required',
      'Barricades around excavation',
    ],
  },
  {
    key: 'fall_protection',
    title: 'Fall protection',
    items: [
      'Harnesses and lanyards inspected',
      'Anchors rated and installed correctly',
      'Guardrails complete at leading edges',
      'Covers on floor and roof openings, marked',
      'Rescue plan in place',
      'Workers trained for the system in use',
    ],
  },
  {
    key: 'equipment',
    title: 'Equipment and crane area',
    items: [
      'Operators qualified',
      'Swing radius barricaded',
      'Spotter used near workers and utilities',
      'Overhead power lines clear',
      'Ground conditions adequate for outriggers',
      'Daily equipment inspections completed',
    ],
  },
];
