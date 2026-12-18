"""Runs the Piper shop Store against moto's DynamoDB, so the real boto3 calls and condition
expressions are checked. Skipped when moto is not installed (CI has no AWS SDK).

    pip install "moto[dynamodb]" boto3 && python3 -m unittest tests.test_piper_shop_moto
"""
import importlib
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

try:
    import boto3
    from moto import mock_aws
except ImportError:  # pragma: no cover
    mock_aws = None

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/piper-shop"))
shop = importlib.import_module("piper_shop")
sys.path.insert(0, str(Path(__file__).resolve().parent))
tests = importlib.import_module("test_piper_shop")


@unittest.skipIf(mock_aws is None, "moto is not installed")
class PiperShopOnMoto(tests.PiperShop):
    """Every PiperShop test, with FakeDynamo replaced by moto."""

    def setUp(self):
        self.aws = mock_aws()
        self.aws.start()
        self.addCleanup(self.aws.stop)
        env = mock.patch.dict(os.environ, {"AWS_DEFAULT_REGION": "us-east-1", "AWS_ACCESS_KEY_ID": "x",
                                           "AWS_SECRET_ACCESS_KEY": "x"})
        env.start()
        self.addCleanup(env.stop)
        db = boto3.client("dynamodb", region_name="us-east-1")
        db.create_table(TableName="piper-test", BillingMode="PAY_PER_REQUEST",
                        AttributeDefinitions=[{"AttributeName": "PK", "AttributeType": "S"},
                                              {"AttributeName": "SK", "AttributeType": "S"}],
                        KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"}, {"AttributeName": "SK", "KeyType": "RANGE"}])
        super().setUp()
        self.db = MotoView(db)
        self.store = shop.Store("piper-test", db)
        for sku, n in dict(classic=5, strawberry=5, grape=5, **{"two-pack": 2, "party-pack": 0}).items():
            db.put_item(TableName="piper-test", Item={"PK": {"S": "STOCK#" + sku}, "SK": {"S": "STOCK"}, "stock": {"N": str(n)}})


class MotoView:
    """Gives the shared tests the same `items` mapping FakeDynamo has."""

    def __init__(self, db):
        self.db = db

    @property
    def items(self):
        rows = self.db.scan(TableName="piper-test")["Items"]
        return {(r["PK"]["S"], r["SK"]["S"]): r for r in rows}


if __name__ == "__main__":
    unittest.main()
