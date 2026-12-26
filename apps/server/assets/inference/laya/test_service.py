import os
import secrets
import unittest
from unittest.mock import Mock

from fastapi.testclient import TestClient
from service import create_app


class ServiceTest(unittest.TestCase):
    def setUp(self):
        token = secrets.token_hex(32)
        self.model = Mock()
        self.client = TestClient(create_app(self.model, token))
        self.headers = {"Authorization": f"Bearer {token}"}
        self.data = {"text": "Wie kann ich meine Rechnung bezahlen?", "labels": ["Rechnung", "Versand"]}

    def test_denies_invalid_requests_before_prediction(self):
        with self.assertRaises(ValueError):
            create_app(self.model, "")
        self.assertEqual(self.client.get("/health").json(), {"ready": True})
        self.assertEqual(self.client.post("/classify", json=self.data).status_code, 401)
        for labels in [[], ["A", "A"], ["A", " "], ["A", "B" * 33]]:
            res = self.client.post("/classify", json={**self.data, "labels": labels}, headers=self.headers)
            self.assertEqual(res.status_code, 422)
            self.assertNotIn(self.data["text"], res.text)
        res = self.client.post("/classify", json={"text": "x" * 9000}, headers=self.headers)
        self.assertEqual(res.status_code, 413)
        self.model.predict.assert_not_called()

    def test_limits_output_and_hides_internal_errors(self):
        self.model.predict.return_value = {"answers": {"topic": {"choice": "Rechnung", "probabilities": {}}}}
        res = self.client.post("/classify", json=self.data, headers=self.headers)
        self.assertEqual(res.json(), {"label": "Rechnung", "probabilities": {}})
        self.model.predict.side_effect = RuntimeError(self.data["text"])
        res = self.client.post("/classify", json=self.data, headers=self.headers)
        self.assertEqual(res.status_code, 503)
        self.assertNotIn(self.data["text"], res.text)

    @unittest.skipUnless(os.getenv("LAYA_TEST_MODEL"), "Optional CPU smoke test")
    def test_cpu(self):
        import laya
        model = laya.load(os.environ["LAYA_TEST_MODEL"], device="cpu")
        token = secrets.token_hex(32)
        client = TestClient(create_app(model, token))
        res = client.post("/classify", json=self.data, headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["label"], "Rechnung")
        self.assertAlmostEqual(sum(res.json()["probabilities"].values()), 1, places=3)
