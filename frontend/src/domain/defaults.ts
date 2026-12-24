import { defaultPermissions, normalizePermissions } from './roles'
import { defaultDocumentSettings, normalizeDocumentSettings } from './documentDefaults'
import { DEFAULT_DESIGN_SPLIT, normalizeDesignSplit } from './designPhases'
import type { PaymentSlab, Settings, SlabDue } from './types'

/** Settings a new company starts with, before anyone changes them in Settings. */
export function defaultSettings(): Settings {
  return {
    designPaymentSplit: { ...DEFAULT_DESIGN_SPLIT },
    executionPaymentSlabs: [
      { label: 'Work start', percent: 50, dueAt: 'workStarted' },
      { label: 'Hardscape complete', percent: 25, dueAt: 'hardscape' },
      { label: 'Softscape complete', percent: 20, dueAt: 'softscape' },
      { label: 'Handover', percent: 5, dueAt: 'completed' },
    ],
    // ₹4 a km on the km past the first 30 each day, as the company pays it.
    taEnabled: true,
    taRatePerKm: 4,
    taFreeKm: 30,
    photosMandatory: false,
    photoMaxPx: 1600,
    photoMaxKb: 300,
    freeMaintenanceMonths: 1,
    permissions: defaultPermissions(),
    holidays: [],
    workHours: { start: '09:00', end: '18:00', halfDayEnd: '13:30' },
    // Execution workers and foremen: 8 to 5, and ₹100 an hour once a day runs longer than that.
    crewHours: { start: '08:00', end: '17:00', halfDayEnd: '12:30' },
    otRatePerHour: 100,
    workerSkills: [
      'Carpenter', 'Driver / Helper', 'Electrician', 'Foreman / Hardscape', 'Foreman / Lawn', 'Foreman / Planting',
      'Gardener', 'Helper', 'Lawn Specialist', 'Mason', 'Painter', 'Plumber / Irrigation', 'Tile & Paver Layer',
      'Welder / Fabricator',
    ],
    documents: defaultDocumentSettings(),
  }
}

/**
 * Settings as stored, brought up to date: anything added since they were saved
 * starts from the defaults, and renamed or new permission modules are filled in.
 */
export function normalizeSettings(stored?: Partial<Settings> | null): Settings {
  const defaults = defaultSettings()
  if (!stored) return defaults
  return {
    ...defaults,
    ...stored,
    ...taFrom(stored),
    permissions: normalizePermissions(stored.permissions),
    designPaymentSplit: normalizeDesignSplit(stored.designPaymentSplit),
    executionPaymentSlabs: normalizeSlabs(stored.executionPaymentSlabs ?? defaults.executionPaymentSlabs),
    documents: normalizeDocumentSettings(stored.documents),
  }
}

/**
 * TA was off with no rate until the company set its rule: ₹4 a km past the
 * first 30 km. Settings saved before then that never set a rate take that rule;
 * any rate someone set is kept as it is.
 */
function taFrom(stored: Partial<Settings>): Pick<Settings, 'taEnabled' | 'taRatePerKm' | 'taFreeKm'> {
  const defaults = defaultSettings()
  if (stored.taFreeKm === undefined && !stored.taRatePerKm) {
    return { taEnabled: defaults.taEnabled, taRatePerKm: defaults.taRatePerKm, taFreeKm: defaults.taFreeKm }
  }
  return {
    taEnabled: stored.taEnabled ?? defaults.taEnabled,
    taRatePerKm: stored.taRatePerKm ?? defaults.taRatePerKm,
    taFreeKm: stored.taFreeKm ?? defaults.taFreeKm,
  }
}

/**
 * Slabs saved before each said when it falls due get one from its name, or
 * failing that its place: the first when work starts, the rest at completion.
 */
function normalizeSlabs(slabs: Partial<PaymentSlab>[]): PaymentSlab[] {
  return slabs.map((slab, i) => {
    const label = slab.label ?? ''
    const guessed: SlabDue = /hardscape/i.test(label) ? 'hardscape'
      : /softscape|planting|lawn/i.test(label) ? 'softscape'
        : /mep|irrigation|electric|drainage|plumb/i.test(label) ? 'mep'
          : i === 0 || /start|advance|mobili/i.test(label) ? 'workStarted'
            : 'completed'
    return { label, percent: slab.percent ?? 0, dueAt: slab.dueAt ?? guessed }
  })
}
