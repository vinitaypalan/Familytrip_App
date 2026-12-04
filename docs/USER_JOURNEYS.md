# FamilyTrip User Journeys

**Status:** Proposed MVP journeys for product-owner review  
**Related requirements:** [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md)

## 1. Visitor to household Owner

1. A visitor opens the public landing page and chooses **Sign up**.
2. They register using an email address and provider-managed credentials.
3. They verify the email and sign in.
4. With no households, they choose **Create household**, enter a name, and
   confirm.
5. The system creates the household and an Owner membership for the
   authenticated person. The dashboard opens the new household.
6. The Owner can create a trip, then invite relatives as Members or Viewers.

**Acceptance checks**

- No household is created before email verification and authenticated
  confirmation.
- The creator is the initial Owner; the browser cannot choose another owner
  identity.
- Landing, sign-up and verification pages contain no household data.

## 2. Owner invites a relative

1. The Owner opens household members and selects **Invite**.
2. They enter the invitee's email address and choose Member or Viewer.
3. The system sends an invitation or provides a one-time invitation link,
   depending on the approved delivery option.
4. The invitee opens the link, signs in or registers, and verifies the same
   email address.
5. They accept. The system atomically consumes the invitation and creates a
   household membership with the invited role.
6. The invitee sees the household in their household chooser.

**Alternate outcomes**

- Wrong verified email: show a generic mismatch and do not reveal household
  details; allow the user to switch account or request a new invite.
- Expired, revoked or already-used token: reject and direct them to request a
  fresh invitation.
- Owner revokes an invitation: its link becomes unusable immediately.
- Link forwarded to someone else: the recipient must still authenticate with
  the invited verified email.

**Acceptance checks**

- The token is random, single use and stored only as a verifier/hash.
- Repeated or concurrent acceptance results in at most one membership.
- Household details are not returned before authentication and invite checks.

## 3. Member plans a trip together

1. A Member opens a household and creates a trip with name, dates, destination
   text and optional budget/currency.
2. They add dated itinerary entries with times, text location and notes.
3. They record expenses in the trip currency and see the budget context.
4. They create packing lists and mark items packed as the household prepares.
5. They upload a booking document to the trip.
6. Other Members can edit; Viewers can read and download but cannot change
   content.

**Acceptance checks**

- All writes are attributed to the authenticated user and scoped to the
  authenticated household membership.
- A Viewer attempting a write via a direct API request is denied.
- Another household's guessed trip or document identifier is inaccessible.
- No live price, paid map or payment feature is presented.

## 4. Viewer reviews plans and exports data

1. A Viewer opens a household invitation after matching their verified email.
2. They review the trip itinerary, budget, packing lists and booking documents.
3. They can request a personal-data export containing their own profile and
   membership records.
4. If permitted by the approved export policy, they can separately request a
   household export.
5. The system explains that the household export includes household data and
   original booking documents.
6. The Viewer retrieves either export through an authenticated, short-lived
   download link.

**Acceptance checks**

- Viewer access is read-only throughout the application and API.
- Export access is checked against current membership when requested and
  retrieved.
- A personal export does not disclose other members' personal account data.
- The download expires after the approved duration; proposed default is 24
  hours.

## 5. Ownership transfer and leaving a household

1. An Owner opens member management and chooses an accepted member as successor.
2. They review the target identity and confirm transfer.
3. The system atomically grants Owner to the target and applies the selected
   outcome to the initiating Owner (remain Owner or become Member).
4. The initiating Owner may then leave if at least one Owner remains.

If a sole Owner attempts to leave, be removed, or be demoted, the action is
blocked and the interface offers ownership transfer or household deletion.

**Acceptance checks**

- Only an Owner can initiate transfer.
- Only an accepted current member can receive ownership.
- The operation cannot result in zero Owners, including under concurrent
  membership changes.

## 6. Account deletion

1. A signed-in person opens account settings and requests account deletion.
2. The system lists their memberships and explains shared-data consequences.
3. They transfer/delete each household they own and leave other households.
4. The system asks for explicit confirmation and explains any deletion grace
   period.
5. On confirmation, sessions are revoked, pending invitations issued by the
   account are invalidated where applicable, personal account data is removed
   or anonymised, and shared household content remains with neutral attribution.
6. The identity account and remaining personal data are purged according to the
   approved retention schedule.

**Acceptance checks**

- The user cannot accidentally strand an active household without an Owner.
- Shared planning data is not silently removed from other members.
- A deletion status and completion expectation are visible to the user.

## 7. Household deletion

1. An Owner requests household deletion and is offered an export first.
2. The system explains that all members lose access immediately, and details
   the proposed 30-day permanent-deletion grace period.
3. The Owner confirms with a deliberate action (for example, re-entering the
   household name).
4. Household API access and document download are disabled immediately.
5. Members are notified without exposing content to non-members; after the
   grace period, structured data and private files are purged as approved.

**Acceptance checks**

- Only a current Owner can request deletion.
- Deletion blocks data and document access before background purge completes.
- The system provides a clear deletion status and follows the approved backup
  retention policy.

## 8. Common failure and recovery journeys

- **Session expires during edit:** preserve safe unsent form state, require
  sign-in, then re-check membership before retrying; never imply the save
  succeeded.
- **Concurrent edit:** identify that the record changed and offer refresh or
  retry; do not silently overwrite.
- **Network interruption:** show retry and the last confirmed save state.
- **Upload/download link expires:** request a new authorised link rather than
  extending or reusing an old URL.
- **Access is revoked while a page is open:** the next protected operation is
  denied; clear stale private content from the application view.
- **Export or deletion is processing:** show status and prevent duplicate
  destructive requests.

## 9. Accessibility and responsive expectations

- All flows work with keyboard and screen-reader navigation.
- Controls have persistent labels, visible focus, meaningful errors and status
  announcements.
- Role and packed states do not rely on colour alone.
- Layouts remain usable on narrow mobile screens; destructive and role-changing
  actions are clearly distinguished and confirmed.
