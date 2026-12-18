#!/usr/bin/env python3
"""Manage Piper Sandwich Shop products and look up orders. Run in CloudShell as IAM user alanray.

There is no admin web page: access is your AWS sign-in. Every command checks the AWS account first.

  python3 scripts/piper_shop_admin.py list
  python3 scripts/piper_shop_admin.py seed                      # create missing products as drafts (no price, no stock)
  python3 scripts/piper_shop_admin.py set classic --price 6.50 --stock 12
  python3 scripts/piper_shop_admin.py set classic --status active   # needs a price; sales also need SALES_ENABLED=true
  python3 scripts/piper_shop_admin.py set classic --status draft
  python3 scripts/piper_shop_admin.py orders [--status paid]

Refunds are issued in the Stripe Dashboard (Payments > the payment > Refund). The webhook then marks the
order refunded. Food is never restocked after a refund.
"""
import argparse
import json
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

ACCOUNT = "856551316572"
TABLE = "piper-shop"
ROOT = Path(__file__).resolve().parent.parent


def connect():
    import boto3
    who = boto3.client("sts").get_caller_identity()
    if who["Account"] != ACCOUNT:
        sys.exit(f"Wrong AWS account {who['Account']}; expected {ACCOUNT}. Nothing changed.")
    if who["Arn"].endswith(":root"):
        sys.exit("Signed in as root. Use IAM user alanray. Nothing changed.")
    return boto3.resource("dynamodb", region_name="us-east-1").Table(TABLE)


def cents(text):
    try:
        value = Decimal(text)
    except InvalidOperation:
        sys.exit(f"Not a price: {text}")
    if value <= 0 or value > 500 or value != value.quantize(Decimal("0.01")):
        sys.exit("Price must be between 0.01 and 500.00 with at most 2 decimals.")
    return int(value * 100)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    sub.add_parser("seed")
    s = sub.add_parser("set")
    s.add_argument("id")
    s.add_argument("--price")
    s.add_argument("--stock", type=int)
    s.add_argument("--status", choices=["draft", "active", "hidden"])
    o = sub.add_parser("orders")
    o.add_argument("--status")
    args = ap.parse_args()
    table = connect()

    if args.cmd == "list":
        items = table.scan(FilterExpression="begins_with(pk, :p)", ExpressionAttributeValues={":p": "product#"})["Items"]
        for p in sorted(items, key=lambda x: x["pk"]):
            price = f"${Decimal(p['price_cents']) / 100:.2f}" if "price_cents" in p else "no price"
            print(f"{p['pk'][8:]:12} {p.get('status', 'draft'):7} {price:>9}  stock {p.get('stock', 0)}  {p.get('name', '')}")
    elif args.cmd == "seed":
        catalog = json.loads((ROOT / "site/piper-sandwich/products.json").read_text())["products"]
        for p in catalog:
            try:
                table.put_item(Item={"pk": f"product#{p['id']}", "name": p["name"], "status": "draft", "stock": 0},
                               ConditionExpression="attribute_not_exists(pk)")
                print("created draft", p["id"])
            except table.meta.client.exceptions.ConditionalCheckFailedException:
                print("exists", p["id"])
    elif args.cmd == "set":
        item = table.get_item(Key={"pk": f"product#{args.id}"}).get("Item")
        if not item:
            sys.exit(f"No product {args.id}. Run seed first.")
        if args.price is not None:
            item["price_cents"] = cents(args.price)
        if args.stock is not None:
            if not 0 <= args.stock <= 10000:
                sys.exit("Stock must be 0 to 10000.")
            item["stock"] = args.stock
        if args.status:
            if args.status == "active" and "price_cents" not in item:
                sys.exit("Set a price before activating.")
            item["status"] = args.status
        table.put_item(Item=item)
        print("saved", {k: v for k, v in item.items() if k != "pk"})
    elif args.cmd == "orders":
        items = table.scan(FilterExpression="begins_with(pk, :p)", ExpressionAttributeValues={":p": "order#"})["Items"]
        for o in sorted(items, key=lambda x: x.get("created_at", 0)):
            if args.status and o.get("status") != args.status:
                continue
            lines = ", ".join(f"{l['quantity']}x {l['id']}" for l in o.get("items", []))
            flag = "  NEEDS REVIEW" if o.get("needs_review") else ""
            print(f"{o['pk'][6:14].upper()} {o.get('status'):18} ${Decimal(o.get('total_cents', 0)) / 100:>7.2f}  {lines}{flag}")


if __name__ == "__main__":
    main()
