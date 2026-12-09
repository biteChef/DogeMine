"""Operator-only DOGE payout command. Use a persistent, private SQLite journal.
Run after independently reconciling and approving a funded withdrawal:
FAUCETPAY_API_KEY set in environment, then
python server/faucetpay.py JOURNAL.sqlite REQUEST_UUID LINKED_ADDRESS 1.234567 --approve
Record the returned payout ID in Admin. Reconcile uncertain sends with FaucetPay.
"""
import argparse
import json
import os
import re
import sqlite3
import urllib.parse
import urllib.request
import uuid
from decimal import Decimal


def send(journal, request_id, recipient, amount, key, opener=urllib.request.urlopen):
    if not re.fullmatch(r'\d{1,9}(?:\.\d{1,6})?', amount) or Decimal(amount) <= 0:
        raise ValueError('Positive DOGE amount with up to six decimals required')
    request_id = str(uuid.UUID(request_id))
    units = int(Decimal(amount) * 100000000)
    if not key or not recipient.strip():
        raise ValueError('API key and recipient required')
    with sqlite3.connect(journal) as db:
        db.execute('CREATE TABLE IF NOT EXISTS payouts (id TEXT PRIMARY KEY, recipient TEXT, units INTEGER, status TEXT, reference TEXT)')
        # Commit the exclusive claim before making a request with an uncertain outcome.
        db.execute('INSERT INTO payouts VALUES (?,?,?,?,?)', (request_id, recipient, units, 'Needs reconciliation', None))
        db.commit()
        body = urllib.parse.urlencode(dict(api_key=key, currency='DOGE', amount=units, to=recipient)).encode()
        with opener('https://faucetpay.io/api/v1/send', data=body, timeout=20) as response:
            result = json.load(response)
        if str(result.get('status')) != '200' or not result.get('payout_id'):
            raise RuntimeError('Payment unconfirmed. Reconcile this request before further action.')
        receipt = str(result['payout_id'])
        db.execute('UPDATE payouts SET status=?, reference=? WHERE id=?', ('Paid', receipt, request_id))
        return receipt


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ('journal', 'request_id', 'recipient', 'amount'):
        parser.add_argument(field)
    parser.add_argument('--approve', action='store_true', required=True)
    args = parser.parse_args()
    print(send(args.journal, args.request_id, args.recipient, args.amount, os.environ['FAUCETPAY_API_KEY']))
