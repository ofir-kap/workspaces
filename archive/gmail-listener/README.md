# Gmail listener (retired)

A Google Apps Script that read GitHub notification emails every minute and started the reviewer task.
It is not part of the working setup and is kept only for reference.

Why it was dropped:

- GitHub's emails arrived one to four hours late on the day it was tried, so it was always behind the page.
- It did not start a review even for an email that had arrived. The cause was never confirmed; the script
  re-reads a full day of mail every minute, which may run into Google's daily limits, and it skips mail that
  arrives late or out of order.
- The page now asks GitHub directly once a minute, which does not depend on email.

`Code.gs` still names the original reviewer and repository in its constants.
