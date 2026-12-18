#!/usr/bin/env python3
"""Piper Sandwich Shop admin: stock levels and orders. Run from CloudShell as IAM user alanray.

There is no public admin page: administration needs AWS credentials for account 856551316572.
Writes are dry runs unless --execute is given.

  python3 scripts/piper_inventory.py show
  python3 scripts/piper_inventory.py seed-test            [--execute]  test_stock from catalog.json (staging only)
  python3 scripts/piper_inventory.py set classic 24       [--execute]
  python3 scripts/piper_inventory.py orders [--status refund_needed]

Table name: --table, or PIPER_TABLE, default piper-shop-staging.
"""
import argparse
import json
import os
import sys
from pathlib import Path

ACCOUNT = "856551316572"
CATALOG = json.loads((Path(__file__).resolve().parent.parent / "backend/piper-shop/catalog.json").read_text())
SKUS = [p["sku"] for p in CATALOG["products"]]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--table", default=os.environ.get("PIPER_TABLE", "piper-shop-staging"))
    ap.add_argument("--execute", action="store_true", help="write changes (default is a dry run)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("show")
    sub.add_parser("seed-test")
    s = sub.add_parser("set")
    s.add_argument("sku", choices=SKUS)
    s.add_argument("stock", type=int)
    o = sub.add_parser("orders")
    o.add_argument("--status", choices=["pending", "paid", "expired", "failed", "refund_needed", "review"])
    args = ap.parse_args(argv)

    import boto3
    who = boto3.client("sts").get_caller_identity()
    if who["Account"] != ACCOUNT:
        sys.exit("Stopped: signed in to account %s, expected %s." % (who["Account"], ACCOUNT))
    if who["Arn"].endswith(":root"):
        sys.exit("Stopped: signed in as root. Use IAM user alanray.")
    db = boto3.client("dynamodb", region_name="us-east-1")

    def key(sku):
        return {"PK": {"S": "STOCK#" + sku}, "SK": {"S": "STOCK"}}

    if args.cmd == "show":
        for sku in SKUS:
            item = db.get_item(TableName=args.table, Key=key(sku), ConsistentRead=True).get("Item")
            print("%-12s %s" % (sku, item["stock"]["N"] if item else "(not set)"))
        return

    if args.cmd == "orders":
        kw = {"TableName": args.table, "FilterExpression": "SK = :o", "ExpressionAttributeValues": {":o": {"S": "ORDER"}}}
        if args.status:
            kw["FilterExpression"] += " AND #s = :s"
            kw["ExpressionAttributeNames"] = {"#s": "status"}
            kw["ExpressionAttributeValues"][":s"] = {"S": args.status}
        for page in db.get_paginator("scan").paginate(**kw):
            for it in page["Items"]:
                if it["PK"]["S"].startswith("ORDER#"):
                    print(it["PK"]["S"][6:], it["status"]["S"], it["amount"]["N"], it.get("payment_intent", {}).get("S", ""))
        return

    if args.cmd == "seed-test":
        if "staging" not in args.table:
            sys.exit("Stopped: test stock goes only into a staging table.")
        changes = {p["sku"]: p["test_stock"] for p in CATALOG["products"]}
    else:
        if args.stock < 0 or args.stock > 1000:
            sys.exit("Stock must be 0 to 1000.")
        changes = {args.sku: args.stock}

    for sku, n in changes.items():
        print("%s %s -> %d in %s" % ("SET" if args.execute else "would set", sku, n, args.table))
        if args.execute:
            db.put_item(TableName=args.table, Item=dict(key(sku), stock={"N": str(n)}))
    if not args.execute:
        print("Dry run. Add --execute to write.")


if __name__ == "__main__":
    main()
