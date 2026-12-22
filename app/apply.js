// SPDX-License-Identifier: GPL-3.0-or-later
// goldengate --apply-pending: run by goldengate-extensions.service just before GNOME Shell starts.
import {apply} from './src/pending.js';

apply();
