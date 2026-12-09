import sqlite3
import tempfile
import unittest
import uuid

from server.faucetpay import send


class UncertainPayout(unittest.TestCase):
    def test_timeout_after_submission_blocks_second_send(self):
        requests = []

        def timeout(url, data, timeout):
            requests.append(data)
            raise TimeoutError("No reply after submission")

        with tempfile.NamedTemporaryFile() as journal:
            args = (journal.name, str(uuid.uuid4()), "demo", "1.000001", "test", timeout)
            with self.assertRaises(TimeoutError):
                send(*args)
            with self.assertRaises(sqlite3.IntegrityError):
                send(*args)
            with sqlite3.connect(journal.name) as db:
                self.assertEqual(db.execute("select status from payouts").fetchone()[0], "Needs reconciliation")
            self.assertEqual(len(requests), 1)
