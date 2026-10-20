import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cs2_skins  # noqa: E402


class ShineParamsTest(unittest.TestCase):
    def test_anodized_is_metallic_and_pearlescence_normalised(self):
        shine = cs2_skins.shine_params({'g_flPaintRoughness': 0.2, 'g_vPaintMetalness': [0, 0.3, 0, 0],
                                        'g_flPearlescentScale': 3.0}, 5)
        self.assertEqual(shine, {'shine_schema': 1, 'roughness': 0.2, 'metalness': 0.8, 'pearlescence': 0.5, 'style': 5})

    def test_defaults_and_bad_values(self):
        shine = cs2_skins.shine_params({'g_flPaintRoughness': 'x', 'g_vPaintMetalness': 'y'}, 2)
        self.assertEqual((shine['roughness'], shine['metalness'], shine['pearlescence']), (0.04, 0.0, 0.0))
        self.assertEqual(cs2_skins.shine_params({}, 7)['roughness'], 0.6)

    def test_refresh_writes_only_shine_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'manifest.json').write_text(json.dumps({'weapons': {'ak47': {}, 'knife_karambit': {'kind': 'knife'},
                                                                       'hegrenade': {}, 'c4': {'kind': 'equipment'}}}))
            params = root / 'skins' / 'ak47' / '801' / 'params.json'
            params.parent.mkdir(parents=True)
            params.write_text(json.dumps({'effective_style': 7, 'params': {'g_flPaintRoughness': 0.5}}))
            before = params.read_bytes()
            self.assertEqual(cs2_skins.refresh_shine(root), {'pairs': 1, 'defaults': 2, 'masks': 0})
            self.assertEqual(params.read_bytes(), before)
            self.assertEqual(json.loads((root / 'skins/knife_karambit/_default/shine.json').read_text())['metalness'], 0.9)
            self.assertFalse((root / 'skins/hegrenade').exists())

    def test_mask_per_mesh_set_from_orm_and_cavity(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'manifest.json').write_text(json.dumps({'weapons': {'ak47': {'kind': 'gun'}}}))
            models = root / 'models' / 'ak47'
            models.mkdir(parents=True)
            Image.new('RGB', (1024, 512), (9, 200, 30)).save(models / 'orm.png')
            Image.new('RGB', (64, 64), (1, 2, 3)).save(models / 'color.png')
            (models / 'ak47.gltf').write_text(json.dumps({
                'images': [{'uri': 'color.png'}, {'uri': 'orm.png'}],
                'textures': [{'source': 0}, {'source': 1}],
                'accessors': [{'count': 10}],
                'materials': [{'pbrMetallicRoughness': {'baseColorTexture': {'index': 0},
                                                        'metallicRoughnessTexture': {'index': 1}}}],
                'meshes': [{'name': 'x.vmdl_c.body_legacy', 'primitives': [{'material': 0, 'attributes': {'POSITION': 0}}]}]}))
            kit = root / 'skins' / 'ak47' / '801'
            kit.mkdir(parents=True)
            Image.new('RGB', (256, 256), (255, 0, 0)).save(kit / 'cavity.png')
            (kit / 'params.json').write_text(json.dumps({'legacy_model': True, 'effective_style': 7,
                                                         'inputs': {'cavity': 'cavity.png'}, 'params': {}}))
            self.assertEqual(cs2_skins.refresh_shine(root), {'pairs': 1, 'defaults': 1, 'masks': 1})
            with Image.open(root / 'skins/ak47/_default/shine_mask_body_legacy.png') as mask:
                self.assertEqual(mask.size, (512, 256))
                self.assertEqual(mask.getpixel((10, 10)), (200, 30, 255))


if __name__ == '__main__':
    unittest.main()
