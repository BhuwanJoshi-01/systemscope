<?php

use App\Http\Controllers\PhotoController;
use Illuminate\Support\Facades\Route;

Route::get('/', function () {
    return view('welcome');
});

Route::view('/about', 'about');
Route::redirect('/home', '/');

Route::resource('photos', PhotoController::class)->except(['destroy']);

Route::middleware('auth')->prefix('admin')->group(function () {
    Route::get('/dashboard', [DashboardController::class, 'index'])->name('admin.dashboard');
    Route::match(['get', 'post'], '/settings', [SettingsController::class, 'update']);
});

require __DIR__.'/auth.php';
