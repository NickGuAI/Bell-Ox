// Offline adapter shared by the store and command contract tests.
export function fakeCredentialsGoogle() {
  const account = 'owner@example.com';
  const folder = { id: 'F1', title: 'OxBell', mimeType: 'application/vnd.google-apps.folder', owner: account, trashed: false };
  const state = { rows: [], sheets: [], calls: [], permissions: {}, failure: undefined, saved: undefined };
  const folderStore = { read: async () => state.saved, write: async (value) => { state.saved = value; } };
  const gwscli = {
    account,
    async call(service, command, flags = {}) {
      state.calls.push({ service, command, flags });
      if (state.failure) throw state.failure;
      let value;
      if (command === 'get_file_metadata') value = folder;
      else if (command === 'search_files') value = { files: flags.query.includes("title = 'OxBell'") ? [folder] : state.sheets };
      else if (command === 'get_file_permissions') value = { permissions: state.permissions[flags.fileId] ?? [{ type: 'user', role: 'owner', emailAddress: account }] };
      else if (command === 'create_file') {
        value = { id: 'S1', title: flags.title, mimeType: flags.contentMimeType, owner: account, trashed: false };
        state.sheets.push(value);
      } else if (command === 'get_values') value = { values: state.rows.map((row) => [...row]) };
      else if (command === 'update_values') {
        const start = Number(flags.range.match(/^A(\d+):/)[1]) - 1;
        flags.values.forEach((row, index) => { state.rows[start + index] = JSON.parse(row); });
        value = {};
      } else throw new Error('Unexpected fake Google command');
      return { ok: true, value };
    },
  };
  return { gwscli, folderStore, state };
}
