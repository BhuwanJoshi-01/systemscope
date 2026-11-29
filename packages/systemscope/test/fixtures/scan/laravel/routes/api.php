<?php

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

// Route::get('/commented', fn () => null);

Route::get('/user', function (Request $request) {
    return $request->user();
})->middleware('auth:sanctum');

Route::apiResource('posts.comments', CommentController::class)->only(['index', 'store']);

Route::apiResources([
    'tags' => TagController::class,
]);

Route::group(['prefix' => 'reports', 'middleware' => 'throttle:10'], function () {
    Route::get('/{year}/{month?}', [ReportController::class, 'show']);
    Route::any('/export', [ReportController::class, 'export']);
});

Route::controller(OrderController::class)->group(function () {
    Route::get('/orders/{order}', 'show');
});
