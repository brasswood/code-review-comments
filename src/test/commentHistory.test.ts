import * as assert from 'assert';
import { mapLineAcrossDiff } from '../commentHistory';

suite('Comment line tracking', () => {
    test('moves a comment when lines are inserted before it', () => {
        assert.strictEqual(mapLineAcrossDiff('@@ -2,0 +3,2 @@\n', 4), 6);
    });

    test('moves a comment when lines are removed before it', () => {
        assert.strictEqual(mapLineAcrossDiff('@@ -2,2 +2,0 @@\n', 5), 3);
    });

    test('marks a comment line changed by a diff hunk', () => {
        assert.strictEqual(mapLineAcrossDiff('@@ -3 +3 @@\n', 3), undefined);
    });
});
