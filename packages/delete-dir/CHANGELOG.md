# wf-delete-dir-cli

## 2.0.0

### Major Changes

- Require Node.js 22.18+ and switch to ESM. Match exact directory names, protect sensitive roots, skip links and default to the system trash. Permanent removal requires `--permanent`. Report incomplete scans and cleanup failures with a nonzero exit status.

  Add bounded asynchronous scanning, size and age filters, sorting, a live selection summary, JSON reports, explicit configuration files and non-interactive preview and cleanup.
