import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from python.client import BridgeClient, ClientError


LOCAL = {"url": "ws://127.0.0.1:18443/bridge", "token": "synthetic", "transport": "loopback"}


class SettingsTests(unittest.TestCase):
    def write(self, path, value, encoding="utf-8"):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value if isinstance(value, str) else json.dumps(value), encoding=encoding)
        return path

    def load(self, env):
        with patch.dict(os.environ, env, clear=True):
            return BridgeClient.from_env()

    def test_explicit_client_config_has_priority(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            settings = self.write(root / "global.json", {"clientConfig": "custom/client.json", "runtime": "runtime"})
            self.write(root / "custom/client.json", LOCAL)
            self.write(root / "runtime/.local/agent.json", {"url": "bad"})
            client = self.load({"TETHER_CONFIG_FILE": str(settings)})
            self.assertEqual(client.config, LOCAL)

    def test_runtime_path_is_derived_relative_to_settings_file(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            settings = self.write(root / "settings/config.json", {"runtime": "../runtime", "mcpProfile": "compact"})
            self.write(root / "runtime/.local/agent.json", LOCAL)
            self.assertEqual(self.load({"TETHER_CONFIG_FILE": str(settings)}).config, LOCAL)

    def test_bb_client_config_remains_highest_priority(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            direct = self.write(root / "direct.json", LOCAL)
            self.write(root / "global.json", {"clientConfig": "missing.json"})
            self.assertEqual(self.load({"BB_CLIENT_CONFIG": str(direct), "TETHER_CONFIG_FILE": str(root / "global.json")}).config, LOCAL)

    def test_default_global_path_and_missing_config(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            settings = self.write(root / ("AppData/Roaming/Tether/config.json" if os.name == "nt" else ".config/tether/config.json"), {"clientConfig": "client.json"})
            self.write(settings.parent / "client.json", LOCAL)
            with patch("python.client.Path.home", return_value=root):
                self.assertEqual(self.load({"XDG_CONFIG_HOME": "relative"}).config, LOCAL)
            settings.unlink()
            with patch("python.client.Path.home", return_value=root), self.assertRaises(ClientError) as err:
                self.load({})
            self.assertEqual(err.exception.code, "missingConfigPath")

    def test_explicit_settings_errors_are_sanitized(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for raw in (None, "not-json", "{\"clientConfig\": \"secret\""):
                file = self.write(root / "settings.json", raw or "")
                with self.subTest(raw=raw), self.assertRaises(ClientError) as err:
                    self.load({"TETHER_CONFIG_FILE": str(file)})
                self.assertEqual(err.exception.code, "invalidConfig")
                self.assertEqual(str(err.exception), "invalidConfig")
            settings = self.write(root / "settings.json", {"clientConfig": 42})
            with self.assertRaises(ClientError) as err:
                self.load({"TETHER_CONFIG_FILE": str(settings)})
            self.assertEqual(err.exception.code, "invalidConfig")
            with self.assertRaises(ClientError) as err:
                self.load({"TETHER_CONFIG_FILE": str(root / "absent.json")})
            self.assertEqual(err.exception.code, "invalidConfig")


if __name__ == "__main__":
    unittest.main()
