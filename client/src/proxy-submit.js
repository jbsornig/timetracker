// Proxy mode: an admin acting as an engineer can edit and submit that engineer's piece-rate and
// fixed-price drafts, the same as the engineer could from their own login.

const SUBMITTABLE_TYPES = ['piece_rate', 'fixed_price'];

// The engineer the row belongs to can submit it: the engineer themselves, or an admin acting as them
export function canSubmitAsOwner(timesheet, { isAdmin, actingAs }) {
  if (!isAdmin) return true;
  return Boolean(actingAs) && Number(timesheet.user_id) === Number(actingAs.id);
}

// Drafts in the list that "Submit all drafts" sends for approval
export function getProxySubmittableDrafts(timesheets, actingAs) {
  if (!actingAs) return [];
  return timesheets.filter(ts =>
    ts.status === 'draft'
    && SUBMITTABLE_TYPES.includes(ts.project_type)
    && Number(ts.user_id) === Number(actingAs.id)
  );
}

// Submits each draft in turn; one failure does not stop the rest
export async function submitDrafts(drafts, submitOne) {
  const failures = [];
  for (const draft of drafts) {
    try {
      await submitOne(draft.id);
    } catch (error) {
      failures.push({ draft, message: error.message || 'Submit failed' });
    }
  }
  return { submitted: drafts.length - failures.length, failures };
}
