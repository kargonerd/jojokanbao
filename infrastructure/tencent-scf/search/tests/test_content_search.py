import sys
import unittest
from unittest.mock import patch
from pathlib import Path


SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))

import app as search_app  # noqa: E402


class ContentSearchEs:
    def __init__(self):
        self.index = None
        self.body = None

    def search(self, *, index, body):
        self.index = index
        self.body = body
        return {
            "hits": {
                "total": {"value": 1},
                "hits": [{
                    "_score": 4.2,
                    "_source": {
                        "type": "book",
                        "datasetId": "book-a",
                        "itemId": "book-a:full-book",
                        "title": "第一章",
                        "content": "苹果正文",
                        "source": "测试书库",
                        "metadata": {"chapterId": "chapter:1"},
                    },
                    "highlight": {
                        "title": ["第<mark>一</mark>章"],
                        "content": ["<mark>苹果</mark>正文"],
                    },
                }],
            },
        }


class ContentSearchTests(unittest.TestCase):
    def setUp(self):
        self.original_content_es = search_app.content_es
        self.original_content_index_name = search_app.content_index_name
        environment = patch.dict("os.environ", {"CONTENT_SEARCH_EXPLICIT_DATASETS": ""})
        environment.start()
        self.addCleanup(environment.stop)
        self.fake_es = ContentSearchEs()
        search_app.content_es = self.fake_es
        search_app.content_index_name = "content-test"
        self.client = search_app.app.test_client()

    def tearDown(self):
        search_app.content_es = self.original_content_es
        search_app.content_index_name = self.original_content_index_name

    def test_search_applies_stable_dataset_and_item_filters(self):
        response = self.client.post("/content/search", json={
            "query": "苹果",
            "size": 5,
            "datasetIds": ["book-a"],
            "itemIds": ["book-a:full-book"],
        })
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()["data"]
        self.assertEqual(payload["total"], 1)
        self.assertEqual(payload["results"][0]["metadata"]["chapterId"], "chapter:1")
        self.assertEqual(payload["results"][0]["titleHighlights"], ["第<mark>一</mark>章"])
        self.assertEqual(self.fake_es.index, search_app.content_index_name)
        self.assertEqual(self.fake_es.body["query"]["bool"]["filter"], [
            {"terms": {"datasetId": ["book-a"]}},
            {"terms": {"itemId": ["book-a:full-book"]}},
        ])

    def test_content_client_requires_its_own_complete_credentials(self):
        with patch.dict("os.environ", {
            "CONTENT_ELASTICSEARCH_URL": "https://content.example",
            "CONTENT_ELASTICSEARCH_USERNAME": "elastic",
        }, clear=True):
            self.assertIsNone(search_app.create_elasticsearch_client(
                "CONTENT_ELASTICSEARCH", require_auth=True
            ))

    def test_search_uses_only_the_unified_canonical_fields(self):
        response = self.client.post('/content/search', json={'query': '苹果', 'size': 2})
        results = response.get_json()['data']['results']
        self.assertEqual(len(results), 1)
        self.assertEqual(self.fake_es.body['size'], 2)
        self.assertEqual(
            self.fake_es.body['query']['bool']['must'][0]['multi_match']['fields'],
            ['title^4', 'content'],
        )
        self.assertEqual(self.fake_es.body['query']['bool']['should'][0], {
            'match_phrase': {'title': {'query': '苹果', 'boost': 16}},
        })
        self.assertEqual(self.fake_es.body['_source'], [
            'type', 'datasetId', 'itemId', 'title', 'content', 'date', 'issueYear', 'source', 'metadata',
        ])
        self.assertNotIn('must_not', self.fake_es.body['query']['bool'])
        self.assertNotIn('issueYear', results[0])
        self.assertNotIn('sort', self.fake_es.body)
        self.assertEqual(self.fake_es.body['from'], 0)
        self.assertEqual(self.fake_es.body['track_total_hits'], 10000)

    def test_new_frontend_filters_paginates_and_sorts_the_unified_index(self):
        response = self.client.post('/content/search', json={
            'query': '教育',
            'page': 3,
            'size': 10,
            'datasetIds': ['rmrb'],
            'types': ['newspaper'],
            'startDate': '1988-06-01',
            'endDate': '1988-06-30',
            'sort': 'timeDesc',
        })

        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.fake_es.body['from'], 20)
        self.assertEqual(self.fake_es.body['size'], 10)
        self.assertEqual(self.fake_es.body['query']['bool']['filter'], [
            {'terms': {'datasetId': ['rmrb']}},
            {'terms': {'type': ['newspaper']}},
            {'range': {'date': {'gte': '1988-06-01', 'lte': '1988-06-30'}}},
        ])
        self.assertEqual(self.fake_es.body['sort'], [
            {'date': {'order': 'desc', 'missing': '_last'}},
            {'issueYear': {'order': 'desc', 'missing': '_last', 'unmapped_type': 'integer'}},
            {'itemId': {'order': 'desc'}},
            {'_score': {'order': 'desc'}},
        ])

    def test_date_filter_keeps_exact_matches_and_falls_back_only_for_undated_magazines(self):
        for types in ([], ['magazine'], ['newspaper', 'magazine']):
            with self.subTest(types=types):
                response = self.client.post('/content/search', json={
                    'query': '教育',
                    'types': types,
                    'startDate': '1968-12-15',
                    'endDate': '1970-01-02',
                    'sort': 'timeAsc',
                })
                self.assertEqual(response.status_code, 200)
                self.assertEqual(self.fake_es.body['query']['bool']['filter'][-1], {
                    'bool': {
                        'should': [
                            {'range': {'date': {'gte': '1968-12-15', 'lte': '1970-01-02'}}},
                            {'bool': {
                                'filter': [
                                    {'term': {'type': 'magazine'}},
                                    {'range': {'issueYear': {'gte': 1968, 'lte': 1970}}},
                                ],
                                'must_not': [{'exists': {'field': 'date'}}],
                            }},
                        ],
                        'minimum_should_match': 1,
                    },
                })
                expected_fields = (
                    ['issueYear', 'date'] if types == ['magazine'] else ['date', 'issueYear']
                )
                self.assertEqual(
                    [next(iter(clause)) for clause in self.fake_es.body['sort']],
                    [*expected_fields, 'itemId', '_score'],
                )

    def test_magazine_time_sort_orders_dated_and_undated_issues_by_year(self):
        hits = [
            {
                '_id': 'dated', '_score': 1,
                '_source': {'type': 'magazine', 'datasetId': 'hq', 'itemId': 'hq:195801',
                            'issueYear': 1958, 'date': '1958-06-01'},
            },
            {
                '_id': 'undated', '_score': 2,
                '_source': {'type': 'magazine', 'datasetId': 'hq', 'itemId': 'hq:197501',
                            'issueYear': 1975},
            },
        ]

        def search(*, index, body):
            ordered = hits
            for clause in reversed(body['sort']):
                (field, options), = clause.items()
                if field == '_score':
                    ordered = sorted(ordered, key=lambda hit: hit['_score'], reverse=True)
                    continue
                present = [hit for hit in ordered if field in hit['_source']]
                missing = [hit for hit in ordered if field not in hit['_source']]
                ordered = sorted(present, key=lambda hit: hit['_source'][field],
                                 reverse=options['order'] == 'desc') + missing
            self.fake_es.body = body
            return {'hits': {'total': {'value': len(hits)}, 'hits': ordered}}

        for sort, direction, expected in (
            ('timeAsc', 'asc', ['dated', 'undated']),
            ('timeDesc', 'desc', ['undated', 'dated']),
        ):
            with self.subTest(sort=sort), patch.object(self.fake_es, 'search', side_effect=search):
                response = self.client.post('/content/search', json={
                    'query': '教育', 'types': ['magazine'], 'sort': sort,
                })
                self.assertEqual(response.status_code, 200)
                self.assertEqual(self.fake_es.body['sort'], [
                    {'issueYear': {'order': direction, 'missing': '_last', 'unmapped_type': 'integer'}},
                    {'date': {'order': direction, 'missing': '_last'}},
                    {'itemId': {'order': direction}},
                    {'_score': {'order': 'desc'}},
                ])
                results = response.get_json()['data']['results']
                self.assertEqual([result['documentId'] for result in results], expected)

    def test_explicit_dataset_protection_combines_with_revision_exclusions(self):
        with patch.dict('os.environ', {'CONTENT_SEARCH_EXPLICIT_DATASETS': ' hq, ,rmhb,hq '}):
            with patch.object(search_app.search_state, 'excluded_ids', return_value={'superseded'}):
                for scope in ({}, {'datasetIds': []}, {'datasetIds': None}):
                    with self.subTest(scope=scope):
                        response = self.client.post('/content/search', json={'query': '教育', **scope})
                        self.assertEqual(response.status_code, 200)
                        query = self.fake_es.body['query']['bool']
                        self.assertEqual(query['must_not'], [{'ids': {'values': ['superseded']}}])
                        self.assertEqual(
                            query['must'][0]['bool']['must_not'],
                            [{'terms': {'datasetId': ['hq', 'rmhb']}}],
                        )
                self.client.post('/content/search', json={'query': '教育', 'datasetIds': ['hq']})
                query = self.fake_es.body['query']['bool']
                self.assertEqual(query['must_not'], [{'ids': {'values': ['superseded']}}])
                self.assertNotIn('must_not', query['must'][0]['bool'])
                self.assertEqual(query['must'][0]['bool']['filter'], [{'terms': {'datasetId': ['hq']}}])

    def test_magazine_results_expose_issue_year_with_no_date(self):
        with patch.object(self.fake_es, 'search', return_value={
            'hits': {'total': {'value': 1}, 'hits': [{
                '_id': 'magazine-article',
                '_source': {'type': 'magazine', 'datasetId': 'hq', 'issueYear': 1968},
            }]},
        }), patch.dict('os.environ', {'CONTENT_SEARCH_EXPLICIT_DATASETS': 'hq'}):
            response = self.client.post('/content/search', json={
                'query': '教育', 'datasetIds': ['hq'], 'types': ['magazine'],
            })
        self.assertEqual(response.status_code, 200)
        result, = response.get_json()['data']['results']
        self.assertEqual(result['type'], 'magazine')
        self.assertEqual(result['issueYear'], 1968)
        self.assertNotIn('date', result)

    def test_quoted_query_degrades_to_an_exact_ordered_phrase(self):
        self.client.post('/content/search', json={'query': '“失踪”', 'size': 5})
        must = self.fake_es.body['query']['bool']['must'][0]['multi_match']
        self.assertEqual(must['query'], '失踪')
        self.assertEqual(must['type'], 'phrase')
        self.assertNotIn('operator', must)
        self.assertEqual(self.fake_es.body['query']['bool']['should'][0], {
            'match_phrase': {'title': {'query': '失踪', 'boost': 16}},
        })

    def test_quoted_ascii_and_corner_brackets_also_become_phrases(self):
        self.client.post('/content/search', json={'query': '"失踪人口"', 'size': 5})
        must = self.fake_es.body['query']['bool']['must'][0]['multi_match']
        self.assertEqual(must['query'], '失踪人口')
        self.assertEqual(must['type'], 'phrase')
        self.client.post('/content/search', json={'query': '「失踪」', 'size': 5})
        must = self.fake_es.body['query']['bool']['must'][0]['multi_match']
        self.assertEqual(must['query'], '失踪')
        self.assertEqual(must['type'], 'phrase')

    def test_quotes_inside_a_larger_query_become_phrase_clauses(self):
        # Quotes are normalised before tokenising, so even a mismatched pair
        # (or brackets mid-word) splits into term + phrase clauses, matching
        # the retired /search endpoint's query_string behaviour.
        self.client.post('/content/search', json={'query': '“失踪"', 'size': 5})
        must = self.fake_es.body['query']['bool']['must'][0]['multi_match']
        self.assertEqual(must['query'], '失踪')
        self.assertEqual(must['type'], 'phrase')
        self.client.post('/content/search', json={'query': '前“失踪”后', 'size': 5})
        structure = self.fake_es.body['query']['bool']['must'][0]['bool']
        self.assertEqual(structure['must'][0]['multi_match']['query'], '前')
        self.assertEqual(structure['must'][1]['multi_match']['type'], 'phrase')
        self.assertEqual(structure['must'][1]['multi_match']['query'], '失踪')
        self.assertEqual(structure['must'][2]['multi_match']['query'], '后')

    def test_boolean_operators_build_bool_clauses(self):
        self.client.post('/content/search', json={'query': '失踪 AND NOT 案件', 'size': 5})
        structure = self.fake_es.body['query']['bool']['must'][0]['bool']
        self.assertEqual(structure['must'][0]['multi_match']['query'], '失踪')
        self.assertEqual(structure['must'][0]['multi_match']['operator'], 'and')
        self.assertEqual(structure['must_not'][0]['multi_match']['query'], '案件')
        self.assertEqual(self.fake_es.body['query']['bool']['should'][0], {
            'match_phrase': {'title': {'query': '失踪', 'boost': 16}},
        })

    def test_lowercase_and_or_not_are_normalised_like_the_old_endpoint(self):
        self.client.post('/content/search', json={'query': '失踪 and not 案件', 'size': 5})
        structure = self.fake_es.body['query']['bool']['must'][0]['bool']
        self.assertEqual(len(structure['must']), 1)
        self.assertEqual(len(structure['must_not']), 1)

    def test_or_splits_into_should_groups_with_minimum_should_match(self):
        self.client.post('/content/search', json={'query': '苹果 OR 梨', 'size': 5})
        structure = self.fake_es.body['query']['bool']['must'][0]['bool']
        self.assertEqual(structure['minimum_should_match'], 1)
        self.assertEqual(structure['should'][0]['multi_match']['query'], '苹果')
        self.assertEqual(structure['should'][1]['multi_match']['query'], '梨')

    def test_quoted_phrase_combines_with_boolean_operators(self):
        self.client.post('/content/search', json={'query': '"失踪人口" AND 案件', 'size': 5})
        structure = self.fake_es.body['query']['bool']['must'][0]['bool']
        self.assertEqual(structure['must'][0]['multi_match']['type'], 'phrase')
        self.assertEqual(structure['must'][0]['multi_match']['query'], '失踪人口')
        self.assertEqual(structure['must'][1]['multi_match']['query'], '案件')

    def test_operator_only_query_degrades_to_a_term_search(self):
        for raw in ('AND', 'NOT', '""'):
            self.client.post('/content/search', json={'query': raw, 'size': 5})
            must = self.fake_es.body['query']['bool']['must'][0]['multi_match']
            self.assertEqual(must['type'], 'best_fields')
            self.assertEqual(must['query'], raw)

    def test_rejects_invalid_dates_and_pages_beyond_the_result_window(self):
        incomplete = self.client.post('/content/search', json={
            'query': '教育', 'startDate': '1988-06-01',
        })
        malformed = self.client.post('/content/search', json={
            'query': '教育', 'startDate': '1988-02-30', 'endDate': '1988-03-01',
        })
        reversed_range = self.client.post('/content/search', json={
            'query': '教育', 'startDate': '1988-07-01', 'endDate': '1988-06-01',
        })
        too_deep = self.client.post('/content/search', json={
            'query': '教育', 'page': 1001, 'size': 10,
        })

        self.assertEqual(incomplete.status_code, 400)
        self.assertEqual(malformed.status_code, 400)
        self.assertEqual(reversed_range.status_code, 400)
        self.assertEqual(too_deep.status_code, 400)


if __name__ == "__main__":
    unittest.main()
