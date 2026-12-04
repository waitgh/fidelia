# Treasurer's guide

Fidelia keeps your church's offering records. It runs in your web browser, with nothing to install. Your data is locked (encrypted) in the browser before it is saved, so only people with a church password can read it. The people who run the website cannot.

## Setting up (one time)

1. Open the website and choose **Create a church account**. Enter the church name, your name and a sign-in name.
2. Choose where to keep the church file: **Dropbox** or **Google Drive** (a free account is enough for either), or a file on this computer (Chrome or Edge only; only that computer can open it). You can switch later; see *Backups and mistakes*.
3. Choose a password.
4. **Print the recovery key** and keep it somewhere safe, like the church office safe. If every admin forgets their password, this key is the only way back in. There is no “forgot password” email.
5. Go to **Members → Invite someone** and add a second admin. Each person gets their own sign-in name and password. The invite screen tells you what to share:
   - **Dropbox:** share the church's folder with them. They accept Dropbox's invitation (**Join folder**), then in Fidelia choose **Sign in → Dropbox**.
   - **Google Drive:** share the church file with their Google account. In Fidelia they choose **Sign in → Google Drive → Find it in Google Drive** once; if Google asks to allow cookies, they allow them.

## Everyday use

- Changes save automatically. The bottom-left corner shows *Saved* or *Saving…*.
- Only one person can edit at a time. If someone else is editing, you'll see who, and you can still look at everything.
- You'll be signed out after 15 minutes without activity.

## Roles

- **Admin**: everything, including members and the recovery key.
- **Bookkeeper**: offerings, donors, pledges, reports.
- **Viewer**: look only. Give viewers view-only access to the church file: "Can view" in Dropbox, "Viewer" in Google Drive. (A viewer joining with an invite code needs edit access until they have joined; then switch them to view-only.) Viewers can't open Data & Backup or export batches, but anyone with the file and a password could still read everything in it, so only add people you trust with donor information.

## Backups and mistakes

- **Data & Backup → Previous versions** lets an admin go back to an earlier save.
- **Download encrypted backup** saves a copy you can keep elsewhere. It opens with the same passwords.
- **Restore a backup, or move to other storage** (for example from Dropbox to Google Drive): download the backup while nobody is editing, then on the first screen choose **Have a backup file? Restore it…**, choose the file, then pick where it should go. Everyone keeps their sign-in name, password and role. Then share the new file with the other members, and delete or rename the old file so nobody keeps using it.

## Year-end statements

Use a laptop. In Reports, choose donor statements, then **Email statements**. Sign in with the church's Microsoft 365 or Gmail account. Emails go directly from your browser to Microsoft or Google. If sending stops partway, open it again and it continues with the donors not yet sent.

## Getting help

**Data & Backup → Copy diagnostics** copies a short report (counts and version numbers only, no names or amounts) that you can email to whoever helps you.

## Moving from the old Fidelia Ledger app

Your helper runs `scripts/export-old-db.mjs` to make a plain copy of the old database. Then choose **Set up a new church**, open “Moving from the old Fidelia Ledger app?”, and pick that file. Everyone from the old app is listed under Members. An admin sets a new password for each person. Afterwards, delete the plain copy.
